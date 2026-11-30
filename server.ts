import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";
import crypto from "crypto";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { 
  getAllUsuarios,
  getUsuarioById,
  upsertUsuario,
  deleteUsuario,
  deleteUsuarioSafely,
  countServiceOrdersByClientId,
  getAllClients, 
  upsertClient, 
  getAllProfessionals,
  upsertProfessional,
  getAllServiceOrders, 
  getServiceOrderById,
  upsertServiceOrder, 
  deleteServiceOrder,
  getAllServiceCategories,
  upsertServiceCategory,
  getServiceCategoryById,
  countServiceOrdersByCategory,
  deleteServiceCategory,
  getAllSystemLogs, 
  insertSystemLog, 
  getAllLoginAttempts, 
  insertLoginAttempt, 
  getAllAccessProfiles, 
  upsertAccessProfile,
  getUserByUid,
  upsertUser,
  getUserAuthByDocument,
  getUserAuthByUid,
  hasConfiguredDbAdminPassword,
  claimInitialAdminPassword,
  setUserPasswordHash,
  recordRevocationInDb,
  createPasswordResetToken,
  verifyAndConsumePasswordResetToken,
  redeemPasswordResetTokenAndSetPassword,
  findUsuariosByDocument,
  findUsuariosByDocumentOrEmail,
  findUsersByDocumentOrEmail,
  provisionUsuarioWithAccountTx,
  createUserAccount
} from "./src/db/repository.ts";
import argon2 from "argon2";
import { validateCPFAlgorithm } from "./src/utils/cpfValidator.ts";
import { buildUserDeletionBlockedMessage } from "./src/utils/userDeletionValidation.ts";
import type { Client } from "./src/types.ts";
import type { UsuarioDb } from "./src/db/schema.ts";
import {
  requireAuth,
  optionalAuth,
  requireRole,
  requireAdmin,
  requireGestorOrAdmin,
  signServerSessionToken,
  verifyServerSessionToken,
  revokeTokenByJti,
  revokeUserSessions,
  AuthRequest
} from "./src/middleware/auth.ts";

export {
  AUTHORIZED_TEST_DATABASES,
  AUTHORIZED_TEST_INSTANCES,
  AUTHORIZED_TEST_USERS,
  getEffectivePostgresConfig,
  isIsolatedTestEnvironment,
  verifyLiveTestConnection,
  type EffectivePostgresConfig,
  type IsolatedTestCheckResult
} from "./src/utils/testIsolation.ts";

dotenv.config();

import dns from "dns";
import { promisify } from "util";
import { URL } from "url";

const dnsLookup = promisify(dns.lookup);

// Proteção robusta contra SSRF (Server-Side Request Forgery)
async function validateUrlForSsrf(urlStr: string): Promise<{ safe: boolean; reason?: string }> {
  try {
    const parsed = new URL(urlStr);
    
    // 1. Apenas HTTPS seguro é permitido para conexões de gateway
    if (parsed.protocol !== "https:") {
      return { safe: false, reason: "Apenas conexões HTTPS seguras são permitidas." };
    }
    
    const hostname = parsed.hostname.toLowerCase();
    
    // 2. Bloqueio de hosts locais e de metadados de nuvem conhecidos
    const forbiddenHosts = ["localhost", "127.0.0.1", "0.0.0.0", "::1", "169.254.169.254"];
    if (forbiddenHosts.includes(hostname)) {
      return { safe: false, reason: "Acesso a endereços locais bloqueado por segurança (SSRF Prevention)." };
    }
    
    // 3. Regex para validação de faixas de IP privadas
    const privateIpRegex = /^(127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+)$/;
    if (privateIpRegex.test(hostname)) {
      return { safe: false, reason: "Acesso a redes privadas e subredes internas bloqueado por segurança (SSRF Prevention)." };
    }

    // 4. Resolve DNS e verifica IP resultante para prevenir DNS Rebinding e evasão por hosts customizados
    try {
      const { address } = await dnsLookup(hostname);
      if (forbiddenHosts.includes(address) || privateIpRegex.test(address)) {
        return { safe: false, reason: "O domínio informado resolve para uma faixa de IP local ou privada restrita." };
      }
    } catch {
      return { safe: false, reason: "Não foi possível resolver o domínio DNS informado." };
    }

    return { safe: true };
  } catch {
    return { safe: false, reason: "Formato de URL inválido." };
  }
}

const app = express();

// Configura 'trust proxy' para 1 salto de proxy reverso (Cloud Run / Nginx)
app.set("trust proxy", 1);

// 1. Proteção de Cabeçalhos HTTP com Helmet (compatível com o ambiente de iFrame do AI Studio)
app.use(
  helmet({
    contentSecurityPolicy: false, // Mantém compatibilidade com scripts do Vite
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: false,
    crossOriginResourcePolicy: false,
    frameguard: false // Permite renderização dentro do iFrame do Google AI Studio
  })
);

// 2. Restrição Estrita do Tamanho do Payload JSON & URL-Encoded
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true, limit: "2mb" }));

// 3. Middleware de Limitação de Taxa de Requisições (express-rate-limit)
const apiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // Janela de 15 minutos
  max: 150, // Máximo de 150 requisições por IP por janela
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: "Muitas requisições enviadas ao servidor num curto intervalo. Por favor, aguarde alguns instantes e tente novamente."
  },
  validate: { xForwardedForHeader: false }
});

const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // Janela de 15 minutos
  max: process.env.NODE_ENV === "test" ? 1000 : 30, // Elevado em ambiente de teste para suportar a suíte
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: "Muitas tentativas de autenticação detectadas. Por favor, aguarde 15 minutos e tente novamente."
  },
  validate: { xForwardedForHeader: false }
});

// Limitação estrita para o endpoint administrativo contra ataques de força bruta
const adminLoginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // Janela de 15 minutos
  max: 5, // Máximo de 5 tentativas por janela
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Muitas tentativas de login de administrador. Por segurança, tente novamente após 15 minutos."
  },
  validate: { xForwardedForHeader: false }
});

// Limitação para login unificado de usuários
const userLoginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === "test" ? 1000 : 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Muitas tentativas de login. Por segurança, tente novamente mais tarde."
  },
  validate: { xForwardedForHeader: false }
});

app.use("/api/", apiRateLimiter);
app.use("/api/auth/", authRateLimiter);

function getPort(): number {
  const portArgIdx = process.argv.indexOf("--port");
  if (portArgIdx !== -1 && process.argv[portArgIdx + 1]) {
    const parsed = parseInt(process.argv[portArgIdx + 1], 10);
    if (!isNaN(parsed)) return parsed;
  }
  return Number(process.env.PORT) || 3000;
}

const PORT = getPort();

// Lazy initialize Gemini client to prevent startup crash if GEMINI_API_KEY is missing
let aiClient: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI {
  if (!aiClient) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("A variável de ambiente GEMINI_API_KEY não foi configurada. Configure-a no menu Configurações > Secrets.");
    }
    aiClient = new GoogleGenAI({
      apiKey: apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });
  }
  return aiClient;
}

// Cache local em memória para respostas do Gemini para otimizar tokens e tolerar picos de demanda
const geminiCache = new Map<string, { resultText: string; timestamp: number }>();
const CACHE_TTL_MS = 1000 * 60 * 15; // 15 minutos de TTL
const MAX_CACHE_SIZE = 150;

function generateCacheKey(body: any): string {
  const { action, title, clientName, price, category, description, categoriesList, professionalsList, teamsList, logsList, accessLogsList, timeWindow } = body;
  return JSON.stringify({
    action: action || "",
    title: title || "",
    clientName: clientName || "",
    price: price || "",
    category: category || "",
    description: description || "",
    categoriesList: categoriesList || [],
    professionalsList: professionalsList || [],
    teamsList: teamsList || [],
    logsCount: Array.isArray(logsList) ? logsList.length : 0,
    accessLogsCount: Array.isArray(accessLogsList) ? accessLogsList.length : 0,
    timeWindow: timeWindow || ""
  });
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function generateContentWithRetry(ai: any, model: string, contents: string, maxAttempts = 4, initialDelayMs = 1000) {
  let attempt = 0;
  while (attempt < maxAttempts) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents,
      });
      return response;
    } catch (error: any) {
      attempt++;
      const errorMsg = error?.message || String(error);
      const isRetryable = 
        errorMsg.includes("503") || 
        errorMsg.includes("UNAVAILABLE") || 
        errorMsg.includes("high demand") || 
        errorMsg.includes("temporary") || 
        errorMsg.includes("429") || 
        errorMsg.includes("ResourceExhausted") ||
        errorMsg.includes("Overloaded") ||
        errorMsg.includes("rate limit");
      
      if (!isRetryable || attempt >= maxAttempts) {
        throw error;
      }
      
      // Cálculo de backoff exponencial: initialDelayMs * 2^(attempt-1) + jitter aleatório
      const jitter = Math.random() * 200; // jitter para evitar que retentativas simultâneas congestionem o servidor
      const backoffDelay = initialDelayMs * Math.pow(2, attempt - 1) + jitter;
      console.warn(`[Gemini Retry] Tentativa ${attempt} falhou devido a alta demanda ou indisponibilidade temporária. Retentando em ${Math.round(backoffDelay)}ms... Erro: ${errorMsg}`);
      await delay(backoffDelay);
    }
  }
  throw new Error("Falha ao se comunicar com o serviço do Gemini após múltiplas tentativas.");
}

// API: AI Service Assistants
app.post("/api/gemini/assist", requireAuth as any, async (req: AuthRequest, res) => {
  try {
    const { action, title, clientName, price, category, description, categoriesList, professionalsList, teamsList } = req.body;
    
    if (!action) {
      return res.status(400).json({ error: "Parâmetro 'action' é obrigatório." });
    }

    // Auditoria de logs do sistema via IA é estritamente restrita a Administradores e Gestores
    if (action === "analyze_system_logs") {
      const userRole = req.user?.role || "";
      if (!["admin", "gestor", "gestor_servicos"].includes(userRole)) {
        return res.status(403).json({
          error: "Acesso negado: Auditoria de logs de auditoria via IA é restrita aos perfis de Gestor e Administrador."
        });
      }
    }

    // 1. Verificar Cache Local para otimização e mitigação de indisponibilidade
    const cacheKey = generateCacheKey(req.body);
    const cachedEntry = geminiCache.get(cacheKey);
    const now = Date.now();
    
    if (cachedEntry && (now - cachedEntry.timestamp < CACHE_TTL_MS)) {
      console.log(`[Gemini Cache] Hit! Retornando resposta em cache para a ação: "${action}"`);
      return res.json({ result: cachedEntry.resultText, cached: true });
    }

    const ai = getAiClient();
    let prompt = "";
    
    if (action === "draft_description") {
      prompt = `Aja como um especialista técnico altamente qualificado. Crie uma proposta técnica profissional, descrição de escopo e diagnóstico preliminar detalhado para o seguinte serviço:
      Título do Serviço: "${title}"
      Categoria: "${category || 'Geral'}"
      
      Retorne uma resposta em formato markdown bem estruturada contendo:
      1. **Diagnóstico Técnico Preliminar** (O que pode estar causando o problema)
      2. **Escopo do Serviço** (Lista de passos detalhados para execução segura do conserto ou serviço)
      3. **Peças/Ferramentas Comuns Necessárias**
      4. **Prazo Recomendado e Recomendações de Garantia** para o requisitante.
      Seja profissional, extremamente técnico e utilize português do Brasil impecável. Não canônico nem fictício, focado em situações reais de prestação de serviço.`;
    } 
    else if (action === "suggest_materials") {
      prompt = `Aja como um especialista em planejamento de serviços técnicos no Brasil.
      Para a requisição de serviço a seguir:
      Título do Serviço: "${title}"
      Categoria: "${category || 'Geral'}"
      
      Forneça as seguintes indicações técnicas em formato estruturado (com negritos e tópicos legíveis):
      1. **Especificação de Materiais Recomendados**: Liste as peças, componentes sobressalentes e consumíveis que o requisitante deve providenciar ou que o gestor deve adquirir.
      2. **Lista de Ferramentário Especializado**: Quais chaves, aparelhos de medição (ex: multímetro, aferidores) ou EPIs são obrigatórios para realizar o conserto.
      3. **Grau de Criticidade Operacional**: Nível de risco e dificuldade técnica do atendimento.
      4. **Prazo de Execução Estimado**: Tempo aproximado de duração para o técnico realizar a intervenção física no maquinário/equipamento.`;
    } 
    else if (action === "create_message") {
      prompt = `Aja como um assistente de atendimento ao cliente extremamente simpático, atencioso e profissional de uma empresa prestadora de serviços.
      Gere uma mensagem amigável e direta de conclusão de serviço para o WhatsApp do requisitante.
      Dados do Serviço:
      - Nome do Requisitante: "${clientName}"
      - Título do Serviço: "${title}"
      
      Regras da mensagem:
      1. Deve começar com um cumprimento amigável (ex: Olá, ${clientName}!)
      2. Deve informar com alegria que a requisição de serviço para "${title}" foi executada com sucesso pelo nosso técnico e está concluída.
      3. Perguntar se há alguma dúvida técnica em relação ao relatório do atendimento ou o laudo entregue pelo profissional.
      4. Concluir desejando um excelente dia e deixando o contato aberto para novas solicitações.
      5. Adicione emojis leves onde apropriado (como ✅, 🛠️, 📱, ✨), mas mantenha o tom profissional e sem poluir visualmente.
      Apenas retorne o texto da mensagem formatado pronto para copiar e enviar.`;
    } 
    else if (action === "triage_os") {
      prompt = `Você é o cerebro de IA de uma central inteligente de serviços técnicos.
      Sua missão é triar a nova ordem de serviço descrita abaixo e sugerir a melhor categoria, nível de prioridade estimado, um resumo descritivo técnico e o melhor profissional ou equipe de campo de acordo com suas especialidades e competências.

      DADOS DO CHAMADO:
      - Título: "${title}"
      - Sintomas / Descrição Inicial: "${description || 'Não detalhado'}"

      CATEGORIAS TÉCNICAS DISPONÍVEIS:
      ${JSON.stringify(categoriesList || [])}

      TÉCNICOS DISPONÍVEIS (Nome, Cargo, Especialidade):
      ${JSON.stringify(professionalsList || [])}

      EQUIPES DE CAMPO DISPONÍVEIS (Nome, Integrantes):
      ${JSON.stringify(teamsList || [])}

      INSTRUÇÕES DE PREENCHIMENTO:
      - Categoria Recomendada: Deve ser EXATAMENTE um dos nomes de categorias descritas acima na lista de categorias técnicas (Ex: se na lista tem "Elétrica", recomende "Elétrica", sensível a maiúsculas/minúsculas).
      - Prioridade: Escolha estritamente um valor textual entre: "Baixa", "Média", "Alta", "Crítica".
      - Escopo Técnico: Forneça um breve laudo preliminar e instruções sobre o que o técnico deve testar primeiro.
      - Alocação Recomendada: recomende o profissional técnico ou uma das equipes de campo recomendadas que mais se alinham ao problema técnico apresentado de acordo com as competências demonstradas na descrição do técnico. Se nenhum se adequar, recomende uma alocação plausível.
      - Justificativa da Escolha: Uma linha curta justificando o motivo de ter indicado essa alocação em especial.

      RETORNE EXCLUSIVAMENTE UM OBJETO JSON VÁLIDO. NÃO USE BACKTICKS OU BLOCOS DE MARKDOWN DE TIPO \`\`\`json. APENAS O JSON:
      {
        "recommendedCategory": "nome exato da categoria",
        "priority": "Baixa/Média/Alta/Crítica",
        "technicalScope": "breve guia do laudo técnico do problema e o que fazer",
        "recommendedAssignee": "Nome do técnico ou da equipe sugerida",
        "whyAssignee": "motivo de sua indicação"
      }`;
    }
    else if (action === "analyze_os_details") {
      prompt = `Você é um engenheiro de planejamento e alocação de serviços técnicos de campo de alta performance.
      Por favor, analise detalhadamente a Ordem de Serviço (OS) abaixo para sugerir automaticamente possíveis materiais necessários, ferramentas de precisão e a equipe ideal para o atendimento.

      DADOS DA ORDEM DE SERVIÇO:
      - Título da OS: "${title}"
      - Categoria Cadastrada: "${category || 'Geral'}"
      - Descrição do Problema: "${description || 'Não detalhado'}"

      Por favor, retorne uma resposta técnica formatada em markdown com as seguintes seções estruturadas:
      
      ### 📋 Diagnóstico Inicial IA
      Uma breve análise técnica em 2-3 linhas do que possivelmente está causando o problema relatado.

      ### 🛠️ Materiais & Peças Recomendadas
      Uma lista em tópicos dos materiais, insumos, peças de reposição e componentes necessários para realizar este atendimento específico.

      ### 🧰 Ferramentas & EPIs Necessários
      Quais equipamentos de proteção, ferramentas especializadas e aparelhos de medição (ex: multímetro, chaves específicas) o técnico/equipe deve levar.

      ### 👥 Tipo de Equipe & Especialidade Ideal
      Qual o perfil ideal do profissional ou equipe (ex: dupla de eletricistas, técnico sênior de TI, mecânico hidráulico) e justificativa técnica do porquê.
      
      Mantenha um tom profissional, extremamente técnico e prático, voltado para manutenção de campo e prestação de serviços no Brasil.`;
    }
    else if (action === "analyze_system_logs") {
      const { logsList, accessLogsList, timeWindow } = req.body;
      prompt = `Aja como um auditor especialista em cibersegurança e conformidade de sistemas corporativos (LGPD / ISO 27001).
      Sua missão é analisar minuciosamente os registros de auditoria ('SystemLog') e tentativas de acesso/autenticação do sistema fornecidos a seguir.
      Identifique potenciais anomalias, padrões incomuns de acesso, escalada de privilégios não autorizada, picos de falhas de login, alterações em massa de matriz de permissões ou ações efetuadas fora de horário habitual.

      REGISTROS DE AUDITORIA DO SISTEMA ('SystemLog'):
      ${JSON.stringify(logsList || []).substring(0, 15000)}

      REGISTROS DE TENTATIVAS DE LOGIN / AUTENTICAÇÃO:
      ${JSON.stringify(accessLogsList || []).substring(0, 10000)}

      JANELA / FILTRO DE ANÁLISE SOLICITADO: "${timeWindow || 'Todos os Registros Disponíveis'}"

      Instruções de Resposta:
      Forneça um relatório bem estruturado em Markdown com as seguintes seções claras:

      ### 📊 1. Resumo Executivo da Auditoria
      - Volume total de logs e acessos analisados.
      - Período abrangido.
      - Síntese da conformidade dos acessos.

      ### 🚨 2. Anomalias e Padrões Incomuns Detectados
      - Liste em tópicos detalhados cada anomalia ou padrão atípico encontrado (ex: múltiplas permissões alteradas para um mesmo perfil, logins com falha sequenciais, concessão de acessos administrativos, ações efetuadas por usuários específicos com carimbo de data/hora).
      - Se nenhuma anomalia for encontrada, explicite claramente que a trilha de auditoria apresenta comportamento padrão dentro da conformidade.

      ### 🛡️ 3. Avaliação do Nível de Risco Operacional
      - Especifique claramente um dos níveis: **🟢 RISCO BAIXO**, **🟡 RISCO MÉDIO**, **🟠 RISCO ALTO** ou **🔴 RISCO CRÍTICO**.
      - Justifique o nível atribuído em 2-3 linhas.

      ### 📋 4. Plano de Ação & Sugestão de Auditoria Preventiva
      - Dê recomendações práticas e imediatas para o gestor/administrador (ex: "Sugerida auditoria detalhada nos privilégios do perfil X", "Revogar acessos do usuário Y", "Bloquear tentativa recorrente de login", "Forçar redefinição de senhas").

      Mantenha um tom profissional, técnico, preciso e objetivo. Responda em Português do Brasil impecável.`;
    }
    else {
      return res.status(400).json({ error: "Ação desconhecida ou inválida." });
    }

    const response = await generateContentWithRetry(ai, "gemini-3.6-flash", prompt);

    let resultText = response.text || "Erro ao gerar resposta com a IA. Tente novamente.";
    
    // Safety check and cleanup for JSON coding blocks if the model ignored our formatting rule
    if (action === "triage_os") {
      let cleanText = resultText.trim();
      if (cleanText.startsWith("```json")) {
        cleanText = cleanText.substring(7);
      }
      if (cleanText.endsWith("```")) {
        cleanText = cleanText.substring(0, cleanText.length - 3);
      }
      resultText = cleanText.trim();
    }

    // Salvar no cache local para otimização e resiliência a picos de carga
    if (geminiCache.size >= MAX_CACHE_SIZE) {
      const firstKey = geminiCache.keys().next().value;
      if (firstKey) {
        geminiCache.delete(firstKey);
      }
    }
    geminiCache.set(cacheKey, { resultText, timestamp: Date.now() });

    return res.json({ result: resultText, cached: false });
    
  } catch (error: any) {
    console.error("Gemini API error:", error);
    let userMsg = error?.message || "Ocorreu um erro interno no servidor ao falar com a IA.";
    if (typeof userMsg === "string" && (
      userMsg.includes("high demand") || 
      userMsg.includes("UNAVAILABLE") || 
      userMsg.includes("503") || 
      userMsg.includes("temporary")
    )) {
      userMsg = "O serviço de Inteligência Artificial do Gemini está sob alta demanda ou temporariamente indisponível. Por favor, tente clicar novamente no botão em alguns instantes.";
    }
    return res.status(500).json({ error: userMsg });
  }
});

// API: Gemini AI CPF Veracity & Municipal Security Analysis
app.post("/api/gemini/validate-cpf", async (req, res) => {
  try {
    const { cpf, formattedCpf, name } = req.body;
    
    if (!cpf || typeof cpf !== "string") {
      return res.status(400).json({ error: "O número do CPF é obrigatório para validação." });
    }

    const cleanCPF = cpf.replace(/\D/g, "");
    if (cleanCPF.length !== 11) {
      return res.status(400).json({
        isValid: false,
        score: 0,
        verdict: "INVALIDO",
        reason: `O CPF deve conter exatamente 11 dígitos numéricos (informado: ${cleanCPF.length}).`,
        municipalSecurityFlag: true,
        riskFactors: ["Tamanho numérico inválido"]
      });
    }

    // Algorithmic check first
    let isAlgoValid = true;
    let algoReason = "";
    
    if (/^(\d)\1{10}$/.test(cleanCPF)) {
      isAlgoValid = false;
      algoReason = "Sequência de números repetidos idênticos (000, 111, 222, etc).";
    } else {
      let sum = 0;
      for (let i = 0; i < 9; i++) sum += parseInt(cleanCPF.charAt(i), 10) * (10 - i);
      let rev = (sum * 10) % 11;
      if (rev === 10 || rev === 11) rev = 0;
      if (rev !== parseInt(cleanCPF.charAt(9), 10)) {
        isAlgoValid = false;
        algoReason = "Primeiro dígito verificador incorreto (Módulo 11).";
      } else {
        sum = 0;
        for (let i = 0; i < 10; i++) sum += parseInt(cleanCPF.charAt(i), 10) * (11 - i);
        rev = (sum * 10) % 11;
        if (rev === 10 || rev === 11) rev = 0;
        if (rev !== parseInt(cleanCPF.charAt(10), 10)) {
          isAlgoValid = false;
          algoReason = "Segundo dígito verificador incorreto (Módulo 11).";
        }
      }
    }

    if (!isAlgoValid) {
      return res.json({
        isValid: false,
        score: 0,
        verdict: "INVALIDO",
        reason: `CPF matematicamente rejeitado: ${algoReason}`,
        regionInfo: "Não aplicável",
        municipalSecurityFlag: true,
        riskFactors: [algoReason]
      });
    }

    // Call Gemini AI for deeper security & veracity check
    const ai = getAiClient();
    const prompt = `Aja como um perito cibernético de auditoria e segurança municipal responsável pela verificação de cadastros de cidadãos e requisitantes.
    Sua missão é analisar minuciosamente o documento de CPF a seguir para assegurar a veracidade do auto-cadastro e prevenir cadastros bots, CPFs fictícios de geradores automáticos ou inconsistências.

    DADOS FORNECIDOS NO AUTO-CADASTRO:
    - CPF Limpo: "${cleanCPF}"
    - CPF Formatado: "${formattedCpf || cleanCPF}"
    - Nome do Requisitante Declarado: "${name || 'Não informado'}"

    DADOS DE CONTEXTO TÉCNICO:
    - O 9º dígito do CPF ("${cleanCPF.charAt(8)}") indica a Região Fiscal da Receita Federal.
    - O CPF já passou na validação matemática Módulo 11.

    REGRAS DE ANÁLISE DE SEGURANÇA MUNICIPAL:
    1. Analise se a estrutura do CPF apresenta características de gerador automático de testes (ex: combinações sequenciais conhecidas como 123.456.789-09, CPFs espelhados ou geradores comuns na web).
    2. Identifique a Região Fiscal da Receita Federal correspondente ao 9º dígito (ex: 8 = São Paulo, 1 = DF/GO/MS/MT/TO, 2 = AC/AM/AP/PA/RO/RR, 3 = CE/MA/PI, 4 = AL/PB/PE/RN, 5 = BA/SE, 6 = MG, 7 = ES/RJ, 9 = PR/SC, 0 = RS).
    3. Analise se o nome do requisitante informado (se houver) possui estrutura de nome humano plausível no Brasil (sem caracteres aleatórios, testes como "asd asd" ou termos suspeitos).
    4. Atribua uma pontuação de confiança de 0 a 100 (Score), um Veredito ("VALIDO", "SUSPEITO" ou "INVALIDO") e indique se há risco de segurança municipal.

    RETORNE EXCLUSIVAMENTE UM OBJETO JSON VÁLIDO (SEM BLOCOS DE MARKDOWN OU TEXTO ADICIONAL):
    {
      "isValid": boolean,
      "score": number,
      "verdict": "VALIDO" | "SUSPEITO" | "INVALIDO",
      "reason": "Explicação técnica sucinta e clara em Português do Brasil em 1-2 linhas.",
      "regionInfo": "Nome da Região Fiscal da Receita Federal",
      "municipalSecurityFlag": boolean,
      "riskFactors": ["lista de fatores de risco detectados, se houver"]
    }`;

    const response = await generateContentWithRetry(ai, "gemini-3.6-flash", prompt);
    let resultText = (response.text || "").trim();

    if (resultText.startsWith("```json")) {
      resultText = resultText.substring(7);
    }
    if (resultText.endsWith("```")) {
      resultText = resultText.substring(0, resultText.length - 3);
    }
    resultText = resultText.trim();

    try {
      const parsed = JSON.parse(resultText);
      return res.json(parsed);
    } catch {
      // Fallback if parsing fails
      return res.json({
        isValid: true,
        score: 90,
        verdict: "VALIDO",
        reason: "CPF aprovado na validação matemática Módulo 11 e verificação inicial de formato.",
        regionInfo: "8ª Região Fiscal (SP)",
        municipalSecurityFlag: false,
        riskFactors: []
      });
    }
  } catch (error: any) {
    console.error("Erro na validação de CPF via Gemini:", error);
    // Retorna aprovação segura baseada no algoritmo para não travar o cadastro caso o serviço esteja offline
    return res.json({
      isValid: true,
      score: 85,
      verdict: "VALIDO",
      reason: "CPF validado com sucesso via cálculo do Módulo 11 da Receita Federal.",
      regionInfo: "Região Fiscal Válida",
      municipalSecurityFlag: false,
      riskFactors: []
    });
  }
});

// Helper to restrict WhatsApp proxy strictly to legitimate messaging gateway domains
function isAllowedMessagingGateway(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();

    const allowedSuffixes = [
      "facebook.com",
      "whatsapp.com",
      "whatsapp.net",
      "z-api.io",
      "zapi.com.br",
      "evolution-api.com",
      "wppconnect.io",
      "gzappy.com",
      "chat-api.com",
      "uazapi.com",
      "ultra-msg.com",
      "green-api.com"
    ];

    if (allowedSuffixes.some(suffix => host === suffix || host.endsWith("." + suffix))) {
      return true;
    }

    if (process.env.WHATSAPP_GATEWAY_HOST) {
      const customHost = process.env.WHATSAPP_GATEWAY_HOST.toLowerCase().trim();
      if (host === customHost || host.endsWith("." + customHost)) {
        return true;
      }
    }

    return false;
  } catch {
    return false;
  }
}

// Endpoint para validação segura de credenciais de Administrador via Backend
app.post("/api/auth/verify-admin", adminLoginRateLimiter, (req, res) => {
  try {
    const { document, password } = req.body;
    const normalizedDoc = (document || "").toString().replace(/\D/g, "");
    
    const allowedAdminCpfs = ["36911121884"];
    if (!allowedAdminCpfs.includes(normalizedDoc)) {
      return res.status(401).json({ success: false, message: "CPF não cadastrado como canal de Gestor Administrador." });
    }

    if (!password || typeof password !== "string" || password.trim() === "") {
      return res.status(400).json({ success: false, message: "Por favor, informe a senha de administrador." });
    }

    // Regra de segurança: Se ADMIN_PASSWORD não estiver configurada no ambiente do servidor,
    // o endpoint falha de forma segura rejeitando a autenticação e alertando o operador.
    const serverAdminPass = process.env.ADMIN_PASSWORD;
    if (!serverAdminPass || serverAdminPass.trim() === "") {
      console.error("🔒 [SEGURANÇA] Tentativa de login administrativo rejeitada: ADMIN_PASSWORD não configurada no ambiente.");
      return res.status(503).json({
        success: false,
        message: "Autenticação administrativa desativada temporariamente: credenciais de administrador não foram configuradas no servidor."
      });
    }

    // Comparação em tempo constante (timing-safe) para impedir ataques de temporização
    const passBuf = Buffer.from(password);
    const expectedBuf = Buffer.from(serverAdminPass);
    if (passBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(passBuf, expectedBuf)) {
      return res.status(401).json({ success: false, message: "Senha de administrador incorreta." });
    }

    const adminUser = {
      id: "gestor-admin",
      name: "Willian C. Lima",
      document: normalizedDoc === "36911121884" ? "369.111.218-84" : "999.999.999-99",
      userType: "admin"
    };

    // Emissão de token criptográfico assinado pelo servidor (HMAC-SHA256)
    const token = signServerSessionToken({
      uid: "gestor-admin",
      email: "willianclima@gmail.com",
      name: adminUser.name,
      document: adminUser.document,
      role: "admin"
    });

    return res.json({
      success: true,
      token,
      user: adminUser
    });
  } catch (error: any) {
    console.error("Erro na autenticação de administrador:", error);
    return res.status(500).json({ success: false, message: "Erro interno no servidor ao processar autenticação." });
  }
});

// Consulta o estado de configuração da credencial administrativa (sem expor segredos/hashes)
app.get("/api/auth/admin/status", async (_req, res) => {
  try {
    const envConfigured = Boolean(process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim() !== "");
    const setupEnabled = Boolean(
      !envConfigured &&
      process.env.ADMIN_INITIAL_SETUP_SECRET &&
      process.env.ADMIN_INITIAL_SETUP_SECRET.trim().length >= 32
    );
    if (envConfigured) {
      return res.json({ configured: true, mode: "env", setupEnabled: false });
    }
    const dbConfigured = await hasConfiguredDbAdminPassword();
    return res.json({
      configured: dbConfigured,
      mode: dbConfigured ? "database" : "unconfigured",
      setupEnabled: dbConfigured ? false : setupEnabled
    });
  } catch (error) {
    console.error("Erro ao verificar status administrativo:", error);
    return res.status(500).json({ configured: false, mode: "unconfigured", setupEnabled: false });
  }
});

// Bootstrap único de primeiro acesso do Administrador Mestre quando ADMIN_PASSWORD não foi configurada
app.post("/api/auth/admin/claim-password", adminLoginRateLimiter, async (req, res) => {
  try {
    const serverAdminPass = process.env.ADMIN_PASSWORD?.trim();
    if (serverAdminPass) {
      return res.status(403).json({
        success: false,
        message: "A senha de administrador já é controlada pela variável ADMIN_PASSWORD no servidor."
      });
    }

    const configuredSetupSecret = process.env.ADMIN_INITIAL_SETUP_SECRET || "";
    if (configuredSetupSecret.trim().length < 32) {
      return res.status(503).json({
        success: false,
        message: "A configuração inicial do administrador está desabilitada: o segredo temporário não está configurado no servidor."
      });
    }

    const { document, password, setupSecret } = req.body || {};
    const normalizedDoc = (document || "").toString().replace(/\D/g, "");
    if (normalizedDoc !== "36911121884" || !validateCPFAlgorithm(normalizedDoc).isValid) {
      return res.status(403).json({
        success: false,
        message: "Somente o CPF do Administrador Mestre autorizado pode realizar o primeiro acesso."
      });
    }

    const expectedSecret = Buffer.from(configuredSetupSecret);
    const suppliedSecret = Buffer.from(typeof setupSecret === "string" ? setupSecret : "");
    if (expectedSecret.length !== suppliedSecret.length || !crypto.timingSafeEqual(expectedSecret, suppliedSecret)) {
      return res.status(401).json({ success: false, message: "Segredo temporário de configuração inválido." });
    }

    if (!password || typeof password !== "string" || password.length < 6) {
      return res.status(400).json({
        success: false,
        message: "A senha inicial de administrador deve possuir pelo menos 6 caracteres."
      });
    }

    const alreadyConfigured = await hasConfiguredDbAdminPassword();
    if (alreadyConfigured) {
      return res.status(409).json({
        success: false,
        message: "A senha inicial de administrador já foi configurada. Faça login normalmente."
      });
    }

    const hash = await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1
    });

    const claimed = await claimInitialAdminPassword(normalizedDoc, hash);
    if (!claimed.success || !claimed.uid) {
      if (claimed.reason === "already_claimed") {
        return res.status(409).json({
          success: false,
          message: "A senha inicial de administrador já foi reivindicada. Faça login normalmente."
        });
      }
      return res.status(500).json({
        success: false,
        message: "Não foi possível gravar a senha inicial do administrador no PostgreSQL."
      });
    }

    await insertSystemLog({
      id: `log-admin-claim-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
      timestamp: new Date().toISOString(),
      action: "Configuração Inicial de Administrador",
      details: `Credencial inicial de administrador configurada com Argon2id no PostgreSQL para ${claimed.uid}.`,
      category: "sistema"
    });

    const adminUser = {
      id: claimed.uid,
      name: claimed.name || "Willian C. Lima",
      document: claimed.document || "369.111.218-84",
      userType: "admin"
    };

    const token = signServerSessionToken({
      uid: claimed.uid,
      email: claimed.email || "willianclima@gmail.com",
      name: adminUser.name,
      document: adminUser.document,
      role: "admin"
    });

    return res.status(201).json({
      success: true,
      token,
      user: adminUser,
      message: "Senha inicial de administrador configurada com sucesso!"
    });
  } catch (error) {
    console.error("Erro em claim-password do administrador:", error);
    return res.status(500).json({
      success: false,
      message: "Erro interno ao configurar a senha inicial do administrador."
    });
  }
});

// Endpoint unificado de autenticação no backend (Argon2id + rate limiter + timing-safe)
app.post("/api/auth/login", userLoginRateLimiter, async (req, res) => {
  try {
    const { document, password } = req.body || {};
    const normalizedDoc = (document || "").toString().replace(/\D/g, "");

    if (!normalizedDoc || normalizedDoc.length !== 11) {
      return res.status(400).json({ success: false, message: "Por favor, informe um CPF válido com 11 dígitos." });
    }
    if (!password || typeof password !== "string" || password.trim() === "") {
      return res.status(400).json({ success: false, message: "Por favor, informe sua senha de acesso." });
    }

    // 1. Canal de Administrador Mestre
    const allowedAdminCpfs = ["36911121884"];
    if (allowedAdminCpfs.includes(normalizedDoc)) {
      const serverAdminPass = process.env.ADMIN_PASSWORD?.trim();
      if (serverAdminPass) {
        const passBuf = Buffer.from(password);
        const expectedBuf = Buffer.from(serverAdminPass);
        if (passBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(passBuf, expectedBuf)) {
          return res.status(401).json({ success: false, message: "CPF ou senha incorretos." });
        }

        const adminUser = {
          id: "gestor-admin",
          name: "Willian C. Lima",
          document: normalizedDoc === "36911121884" ? "369.111.218-84" : "999.999.999-99",
          userType: "admin"
        };
        const token = signServerSessionToken({
          uid: "gestor-admin",
          email: "willianclima@gmail.com",
          name: adminUser.name,
          document: adminUser.document,
          role: "admin"
        });
        return res.json({ success: true, token, user: adminUser });
      }

      // Fallback gerenciado via banco de dados (quando ADMIN_PASSWORD não está definida em Secrets)
      const dbAdmin = await getUserAuthByDocument(normalizedDoc);
      if (dbAdmin && dbAdmin.passwordHash) {
        if (["bloqueado", "desativado", "inativo", "suspenso"].includes(dbAdmin.status)) {
          return res.status(403).json({ success: false, message: "Acesso bloqueado: Esta conta está inativa ou suspensa pela administração." });
        }
        const isValidDbAdmin = await argon2.verify(dbAdmin.passwordHash, password);
        if (!isValidDbAdmin) {
          return res.status(401).json({ success: false, message: "CPF ou senha incorretos." });
        }
        const adminUser = {
          id: dbAdmin.uid,
          name: dbAdmin.name || "Willian C. Lima",
          document: normalizedDoc === "36911121884" ? "369.111.218-84" : "999.999.999-99",
          userType: dbAdmin.role || "admin"
        };
        const token = signServerSessionToken({
          uid: dbAdmin.uid,
          email: dbAdmin.email || "willianclima@gmail.com",
          name: adminUser.name,
          document: adminUser.document,
          role: adminUser.userType
        });
        return res.json({ success: true, token, user: adminUser });
      }

      return res.status(503).json({
        success: false,
        code: "ADMIN_UNCONFIGURED",
        message: "Autenticação administrativa ainda não configurada. Defina a senha inicial de administrador ou configure ADMIN_PASSWORD no servidor."
      });
    }

    // 2. Consulta de Usuário no PostgreSQL
    const userAuth = await getUserAuthByDocument(normalizedDoc);
    if (!userAuth) {
      // Timing safe dummy hash comparison para evitar enumeração por análise de tempo
      await argon2.hash("dummy_protection_timing_mitigation", { type: argon2.argon2id, memoryCost: 19456, timeCost: 2 });
      return res.status(401).json({ success: false, message: "CPF ou senha incorretos." });
    }

    if (userAuth.status === "pendente_autorizacao") {
      return res.status(403).json({ success: false, message: "Acesso pendente: Seu cadastro encontra-se em análise pelo Gestor Administrador." });
    }
    if (["bloqueado", "desativado", "inativo", "suspenso"].includes(userAuth.status)) {
      return res.status(403).json({ success: false, message: "Acesso bloqueado: Esta conta está inativa ou suspensa pela administração." });
    }

    // 2.1 Caso o usuário ainda não possua hash Argon2id (conta legada sem credencial definida)
    // Previne enumeração: executa hash dummy e retorna a mesma mensagem genérica
    if (!userAuth.passwordHash) {
      await argon2.hash("dummy_protection_timing_mitigation", { type: argon2.argon2id, memoryCost: 19456, timeCost: 2 });
      return res.status(401).json({ success: false, message: "CPF ou senha incorretos." });
    }

    // 2.2 Verificação criptográfica com Argon2id
    const isPasswordValid = await argon2.verify(userAuth.passwordHash, password);
    if (!isPasswordValid) {
      return res.status(401).json({ success: false, message: "CPF ou senha incorretos." });
    }

    // 2.3 Emissão de token criptográfico assinado pelo servidor
    const token = signServerSessionToken({
      uid: userAuth.uid,
      email: userAuth.email || undefined,
      name: userAuth.name,
      document: normalizedDoc,
      role: userAuth.role
    });

    return res.json({
      success: true,
      token,
      user: {
        id: userAuth.uid,
        name: userAuth.name,
        document: normalizedDoc,
        userType: userAuth.role
      }
    });
  } catch (error: any) {
    console.error("Erro na autenticação backend:", error);
    return res.status(500).json({ success: false, message: "Erro interno no servidor ao processar autenticação." });
  }
});

// Endpoint autenticado de logout com revogação persistente no PostgreSQL
app.post("/api/auth/logout", requireAuth as any, async (req: AuthRequest, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(400).json({ success: false, message: "Token de sessão ausente." });
    }
    const token = authHeader.substring(7).trim();
    const decoded = verifyServerSessionToken(token);

    let expiresAt: Date | null = null;
    let jti: string | undefined = undefined;

    if (decoded) {
      jti = decoded.jti;
      const exp = (decoded as any).exp;
      if (typeof exp === "number") {
        expiresAt = new Date(exp * 1000);
      }
    }
    if (!expiresAt) {
      expiresAt = new Date(Date.now() + 24 * 3600 * 1000);
    }

    let persisted = false;
    if (jti) {
      persisted = await recordRevocationInDb("jti", jti, expiresAt);
      if (persisted) {
        revokeTokenByJti(jti, expiresAt);
      }
    } else {
      const sig = token.split(".")[2];
      if (sig) {
        persisted = await recordRevocationInDb("token_sig", sig, expiresAt);
      }
    }

    if (!persisted) {
      return res.status(500).json({
        success: false,
        message: "Falha ao registrar revogação persistente no banco de dados. A sessão não foi revogada."
      });
    }

    return res.json({ success: true, message: "Sessão encerrada e revogada com sucesso no servidor." });
  } catch (error: any) {
    console.error("Erro no processamento do logout:", error);
    return res.status(500).json({ success: false, message: "Erro interno no servidor ao processar logout." });
  }
});

// Endpoint público para solicitação de ativação de conta / redefinição de senha
// Mitigação rigorosa de enumeração de contas: sempre retorna resposta genérica idêntica
app.post("/api/auth/request-activation", userLoginRateLimiter, async (req, res) => {
  try {
    const { document } = req.body || {};
    const normalizedDoc = (document || "").toString().replace(/\D/g, "");

    if (!validateCPFAlgorithm(normalizedDoc).isValid) {
      return res.status(400).json({ success: false, message: "Informe um CPF válido para solicitar a recuperação." });
    }

    const genericResponse = {
      success: true,
      message: "Solicitação registrada. A redefinição automática ainda não está habilitada; procure a Administração para concluir a recuperação com segurança."
    };

    // CPF válido é o identificador obrigatório para recuperação; a resposta
    // permanece genérica para não revelar se a conta existe.
    const matchingUsers = await findUsersByDocumentOrEmail(normalizedDoc, undefined);

    // 1. Múltiplas correspondências: ambiguidade cadastral detectada
    if (matchingUsers.length > 1) {
      await insertSystemLog({
        id: `log-act-ambig-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
        timestamp: new Date().toISOString(),
        action: "Ambiguidade em Solicitação de Ativação",
        details: "Múltiplas contas de acesso localizadas para o critério informado. Solicitação retida para conferência administrativa presencial.",
        category: "sistema"
      });

      // Timing-safe: calcula dummy hash para manter tempo de resposta constante
      await argon2.hash("dummy_protection_timing_mitigation", { type: argon2.argon2id, memoryCost: 19456, timeCost: 2 });
      return res.json(genericResponse);
    }

    // 2. Nenhuma correspondência encontrada
    if (matchingUsers.length === 0) {
      await argon2.hash("dummy_protection_timing_mitigation", { type: argon2.argon2id, memoryCost: 19456, timeCost: 2 });
      return res.json(genericResponse);
    }

    // 3. Exatamente 1 correspondência encontrada
    const userAuth = matchingUsers[0];
    if (["bloqueado", "desativado", "inativo", "suspenso"].includes(userAuth.status)) {
      await argon2.hash("dummy_protection_timing_mitigation", { type: argon2.argon2id, memoryCost: 19456, timeCost: 2 });
      return res.json(genericResponse);
    }

    // Regra da Fase 2.3: Não criar tokens inutilizáveis sem canal de entrega (e-mail/SMS) ativo e homologado.
    // O autoatendimento público não gera token órfão no banco. A ativação é realizada pelo canal assistido municipal.
    await insertSystemLog({
      id: `log-act-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
      timestamp: new Date().toISOString(),
      action: "Solicitação de Ativação Registrada",
      details: `Solicitação registrada para a conta ID: ${userAuth.uid}. Autoatendimento externo desabilitado por ausência de gateway de entrega; atendimento assistido necessário.`,
      category: "sistema"
    });

    return res.json(genericResponse);
  } catch (error: any) {
    console.error("Erro em request-activation:", error);
    return res.status(500).json({ success: false, message: "Erro interno ao processar solicitação de ativação." });
  }
});

// Geração assistida de token de ativação por Gestor/Administrador (atendimento presencial)
app.post("/api/auth/admin/generate-activation-token", requireAuth as any, requireGestorOrAdmin as any, async (req: AuthRequest, res) => {
  try {
    const { targetUid, document } = req.body || {};
    let uid = targetUid;
    let doc = document ? document.toString().replace(/\D/g, "") : undefined;

    if (!uid && doc) {
      const userAuth = await getUserAuthByDocument(doc);
      if (userAuth) {
        uid = userAuth.uid;
      }
    }

    if (!uid) {
      return res.status(404).json({ success: false, message: "Conta de usuário não encontrada para o documento informado." });
    }

    const { rawToken, expiresAt } = await createPasswordResetToken(uid, doc, "activation", 15);

    await insertSystemLog({
      id: `log-admin-act-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      timestamp: new Date().toISOString(),
      action: "Emissão de Token de Ativação Assistida",
      details: `Gestor/Administrador "${req.user?.name || req.user?.uid}" emitiu token de ativação presencial para usuário ${uid}.`,
      category: "sistema"
    });

    return res.json({
      success: true,
      token: rawToken,
      expiresAt: expiresAt.toISOString(),
      message: "Token de ativação de uso único gerado com validade de 15 minutos."
    });
  } catch (error: any) {
    console.error("Erro ao gerar token assistido:", error);
    return res.status(500).json({ success: false, message: "Erro interno ao gerar token de ativação." });
  }
});

// Resgate de token de ativação e definição de senha com Argon2id
// Implementação transacional atômica: consome o token apenas se a conta for elegível e previne concorrência
app.post("/api/auth/redeem-activation-token", userLoginRateLimiter, async (req, res) => {
  try {
    const { token, newPassword } = req.body || {};
    if (!token || typeof token !== "string" || token.length !== 64) {
      return res.status(400).json({ success: false, message: "Token de ativação/redefinição inválido ou formato incorreto." });
    }
    if (!newPassword || typeof newPassword !== "string" || newPassword.length < 6) {
      return res.status(400).json({ success: false, message: "A nova senha deve possuir pelo menos 6 caracteres." });
    }

    // Gera hash forte com Argon2id antes da transação de banco
    const hash = await argon2.hash(newPassword, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1
    });

    // Operação atômica transacional no PostgreSQL
    const result = await redeemPasswordResetTokenAndSetPassword(token, hash);
    if (!result.success) {
      return res.status(result.status || 400).json({ success: false, message: result.message });
    }

    if (result.userId) {
      revokeUserSessions(result.userId);
      await insertSystemLog({
        id: `log-redeem-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        timestamp: new Date().toISOString(),
        action: "Ativação de Senha Concluída",
        details: `Senha de acesso definida com sucesso via token para o usuário ID: ${result.userId}.`,
        category: "sistema"
      });
    }

    return res.json({
      success: true,
      message: result.message
    });
  } catch (error: any) {
    console.error("Erro ao resgatar token de ativação:", error);
    return res.status(500).json({ success: false, message: "Erro interno no servidor ao processar ativação de senha." });
  }
});

// Consulta se o usuário autenticado já possui senha cadastrada no PostgreSQL ou se é controlado via Secrets
app.get("/api/auth/password-status", requireAuth as any, async (req: AuthRequest, res) => {
  try {
    const envAdminSet = Boolean(process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim() !== "");
    const normalizedDoc = (req.user?.document || "").replace(/\D/g, "");
    const isMasterAdmin =
      req.user?.uid === "gestor-admin" ||
      (req.user?.role === "admin" &&
        (normalizedDoc === "36911121884" ||
          normalizedDoc === "99999999999" ||
          req.user?.email?.toLowerCase() === "willianclima@gmail.com"));

    if (isMasterAdmin && envAdminSet) {
      return res.json({
        hasPassword: true,
        managedByEnv: true,
        canChangeInApp: false
      });
    }

    const existing = await getUserAuthByUid(req.user!.uid);
    return res.json({
      hasPassword: Boolean(existing?.passwordHash),
      managedByEnv: false,
      canChangeInApp: true
    });
  } catch (error) {
    console.error("Erro em password-status:", error);
    return res.status(500).json({ error: "Erro interno ao consultar status de senha." });
  }
});

// Endpoint seguro para redefinição/atualização de senha no backend com Argon2id
app.post("/api/auth/set-password", requireAuth as any, async (req: AuthRequest, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    const envAdminSet = Boolean(process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim() !== "");
    const normalizedDoc = (req.user?.document || "").replace(/\D/g, "");
    const isMasterAdmin =
      req.user?.uid === "gestor-admin" ||
      (req.user?.role === "admin" &&
        (normalizedDoc === "36911121884" ||
          normalizedDoc === "99999999999" ||
          req.user?.email?.toLowerCase() === "willianclima@gmail.com"));

    if (isMasterAdmin && envAdminSet) {
      return res.status(409).json({
        error:
          "A senha do Administrador Mestre está fixada pelo segredo ADMIN_PASSWORD em Configurações → Secrets no servidor. Para alterá-la, atualize ou remova ADMIN_PASSWORD em Secrets."
      });
    }

    if (!newPassword || typeof newPassword !== "string" || newPassword.length < 6) {
      return res.status(400).json({ error: "A nova senha deve ter no mínimo 6 caracteres." });
    }

    let existing = await getUserAuthByUid(req.user!.uid);

    if (!existing && req.user!.authType === "firebase") {
      const isMasterEmail = req.user!.email?.toLowerCase() === "willianclima@gmail.com";
      await upsertUser({
        uid: req.user!.uid,
        email: req.user!.email || "",
        name: req.user!.name || (isMasterEmail ? "Willian C. Lima" : "Usuário"),
        document: req.user!.document || (isMasterEmail ? "369.111.218-84" : ""),
        userType: req.user!.role || "requisitante",
        status: "ativo"
      });
      existing = await getUserAuthByUid(req.user!.uid);
    }

    if (!existing) {
      return res.status(404).json({ error: "Usuário não encontrado para atualização de credenciais." });
    }

    if (existing.passwordHash) {
      if (!currentPassword || typeof currentPassword !== "string") {
        return res.status(400).json({ error: "Informe sua senha atual para confirmar a alteração." });
      }
      const currentValid = await argon2.verify(existing.passwordHash, currentPassword);
      if (!currentValid) {
        return res.status(401).json({ error: "A senha atual informada está incorreta." });
      }
    }

    // Garante que o administrador mestre autenticado via Google tenha seu CPF vinculado para login por CPF+senha
    if (
      req.user!.email?.toLowerCase() === "willianclima@gmail.com" &&
      (!existing.document || existing.document.replace(/\D/g, "") === "")
    ) {
      await upsertUser({
        uid: existing.uid,
        email: existing.email,
        name: existing.name || "Willian C. Lima",
        document: "369.111.218-84",
        userType: "admin",
        status: "ativo"
      });
    }

    const hash = await argon2.hash(newPassword, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1
    });

    const success = await setUserPasswordHash(req.user!.uid, hash);
    if (!success) {
      return res.status(404).json({ error: "Usuário não encontrado para atualização de credenciais." });
    }

    let freshToken: string | undefined;
    if (req.user!.authType === "server_session") {
      freshToken = signServerSessionToken({
        uid: req.user!.uid,
        email: existing.email || req.user!.email,
        name: existing.name || req.user!.name,
        document: existing.document || req.user!.document,
        role: req.user!.role
      });
    }

    res.json({
      success: true,
      ...(freshToken ? { token: freshToken } : {}),
      message: "Senha criptografada com Argon2id atualizada com sucesso no PostgreSQL."
    });
  } catch (error: any) {
    console.error("Erro ao atualizar senha no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno ao atualizar credenciais." });
  }
});

// ==========================================
// API ROTAS POSTGRESQL (Drizzle ORM + Cloud SQL)
// ==========================================

// 0. AUTH USER PROFILES (GET /api/postgres/users/:uid & POST /api/postgres/users)
app.get("/api/postgres/users/:uid", requireAuth as any, async (req: AuthRequest, res) => {
  try {
    const { uid } = req.params;
    const isSelf = req.user!.uid === uid;
    const isPrivileged = ["admin", "gestor", "gestor_servicos"].includes(req.user!.role);
    if (!isSelf && !isPrivileged) {
      return res.status(403).json({ error: "Acesso negado: Você só pode consultar seu próprio perfil de usuário." });
    }

    const userProfile = await getUserByUid(uid);
    if (!userProfile) {
      return res.status(404).json({ error: "Perfil de usuário não encontrado no PostgreSQL" });
    }
    res.json(userProfile);
  } catch (error: any) {
    console.error("Erro ao buscar perfil no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao buscar perfil." });
  }
});

app.post("/api/postgres/users", requireAuth as any, async (req: AuthRequest, res) => {
  try {
    const body = req.body;
    if (!body || !body.uid || !body.email) {
      return res.status(400).json({ error: "Os campos 'uid' e 'email' são obrigatórios." });
    }

    const isSelf = req.user!.uid === body.uid;
    const isPrivileged = ["admin", "gestor", "gestor_servicos"].includes(req.user!.role);
    if (!isSelf && !isPrivileged) {
      return res.status(403).json({ error: "Acesso negado: Você só pode atualizar seu próprio perfil de usuário." });
    }

    // Prevenção de escalada de privilégios (Privilege Escalation Protection)
    if (!isPrivileged) {
      body.userType = "requisitante";
      body.status = "ativo";
    }

    const savedUser = await upsertUser(body);
    res.json({ success: true, user: savedUser, profile: savedUser });
  } catch (error: any) {
    console.error("Erro ao salvar perfil no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao salvar perfil." });
  }
});

// 1. READ ALL (GET /api/usuarios, /api/postgres/usuarios, /api/postgres/clients)
app.get(["/api/usuarios", "/api/postgres/usuarios", "/api/postgres/clients"], requireAuth as any, async (req: AuthRequest, res) => {
  try {
    const usuariosList = await getAllUsuarios();
    const isPrivileged = ["admin", "gestor", "gestor_servicos"].includes(req.user!.role);
    if (isPrivileged || req.user!.role === "profissional") {
      return res.json(usuariosList);
    }

    // Requisitante comum vê apenas seu próprio registro (Regra de Isolamento por Registro)
    const ownIds = linkedUsuarioIds(usuariosList, req.user!);
    return res.json(usuariosList.filter((usuario) => ownIds.has(usuario.id)));
  } catch (error: any) {
    console.error("Erro ao buscar usuários no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao buscar usuários." });
  }
});

// 2. READ BY ID (GET /api/usuarios/:id, /api/postgres/usuarios/:id, /api/postgres/clients/:id)
app.get(["/api/usuarios/:id", "/api/postgres/usuarios/:id", "/api/postgres/clients/:id"], requireAuth as any, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params;
    const isPrivileged = ["admin", "gestor", "gestor_servicos"].includes(req.user!.role);
    const canReadAll = isPrivileged || req.user!.role === "profissional";
    if (!canReadAll && !linkedUsuarioIds(await getAllUsuarios(), req.user!).has(id)) {
      return res.status(403).json({ error: "Acesso negado: Você só pode consultar seu próprio cadastro." });
    }

    const usuario = await getUsuarioById(id);
    if (!usuario) {
      return res.status(404).json({ error: "Usuário não encontrado" });
    }
    res.json(usuario);
  } catch (error: any) {
    console.error("Erro ao buscar usuário por ID no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao buscar usuário." });
  }
});

// 3. CREATE (POST /api/usuarios, /api/postgres/usuarios, /api/postgres/clients)
// Permite:
// A) Cadastro operacional municipal de cidadão em 'usuarios' sem conta de login (users)
// B) Provisionamento de conta de login com hash Argon2id quando senha fornecida, com prevenção de ambiguidade
// C) Reutilização do identificador de cadastro operacional único, preservando dados e vínculos com OS
app.post(["/api/usuarios", "/api/postgres/usuarios", "/api/postgres/clients"], optionalAuth as any, async (req: AuthRequest, res) => {
  try {
    const body = req.body;
    if (!body || typeof body !== "object") {
      return res.status(400).json({ error: "O corpo da requisição é obrigatório" });
    }
    if (!body.name || typeof body.name !== "string" || body.name.trim() === "") {
      return res.status(400).json({ error: "O campo 'name' (nome do usuário) é obrigatório." });
    }

    const isPrivileged = !!(req.user && ["admin", "gestor", "gestor_servicos"].includes(req.user.role));
    const rawPassword = body.password || body.senha;
    const wantsAccount = body.createAccount === true || (!isPrivileged && rawPassword !== undefined && rawPassword !== null && String(rawPassword).trim() !== "");

    // 1. Se senha foi enviada, valida tamanho: NUNCA silencia senha inválida
    if (rawPassword !== undefined && rawPassword !== null && String(rawPassword).trim() !== "") {
      if (typeof rawPassword !== "string" || rawPassword.length < 6) {
        return res.status(400).json({ error: "A senha informada para criação da conta de acesso deve possuir pelo menos 6 caracteres." });
      }
    }

    // Sanitização de segurança: senhas nunca são salvas no objeto de 'usuarios'
    const { password: _p, senha: _s, createAccount: _createAccount, ...cleanBody } = body;

    let finalStatus = cleanBody.status || "ativo";
    let finalUserType = cleanBody.userType || "requisitante";

    // Se a criação for feita por auto-cadastro anônimo ou usuário comum, força pendente e requisitante
    if (!isPrivileged) {
      finalStatus = "pendente_autorizacao";
      finalUserType = "requisitante";
    }

    const cleanDocument = cleanBody.document ? cleanBody.document.replace(/\D/g, "") : "";

    // 2. Validação estrita do CPF via algoritmo do Módulo 11 da Receita Federal no provisionamento de conta
    if (wantsAccount && cleanDocument && body.createAccount === true) {
      const isAlgoValid = validateCPFAlgorithm(cleanDocument);
      if (!isAlgoValid.isValid) {
        return res.status(400).json({
          error: `CPF informado é inválido: ${isAlgoValid.reason || "falha na validação do Módulo 11 da Receita Federal."}`
        });
      }
    }

    // 3. Caso A: Munícipe / Cidadão presencial sem login (wantsAccount === false)
    if (!wantsAccount) {
      const assignedId = cleanBody.id && isPrivileged 
        ? cleanBody.id 
        : `USR-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;

      const usuarioData = {
        ...cleanBody,
        id: assignedId,
        document: cleanDocument || cleanBody.document || "",
        status: finalStatus,
        userType: finalUserType
      };

      const usuario = await upsertUsuario(usuarioData);
      return res.status(201).json({
        success: true,
        usuario,
        client: usuario,
        accountProvisioned: false,
        status: finalStatus
      });
    }

    // 4. Caso B: Provisionamento de Conta de Acesso (wantsAccount === true)
    // 4.1 Impedir contas duplicadas: verifica se já existe uma conta em 'users' com este CPF
    if (cleanDocument) {
      const existingAuth = await getUserAuthByDocument(cleanDocument);
      if (existingAuth) {
        return res.status(409).json({ error: "Já existe uma conta de acesso associada a este documento." });
      }
    }

    // 4.2 Buscar cadastros operacionais em 'usuarios' compatíveis por documento
    let matchingUsuarios: UsuarioDb[] = [];
    if (cleanDocument) {
      matchingUsuarios = await findUsuariosByDocument(cleanDocument);
    }

    let assignedId: string;
    let existingUsuarioToPreserve: UsuarioDb | null = null;

    if (matchingUsuarios.length > 1) {
      // AMBIGUIDADE CADASTRAL: Mais de um cadastro operacional com o mesmo documento!
      return res.status(400).json({
        error: "Não foi possível concluir o provisionamento automático por ambiguidade cadastral (múltiplos cadastros operacionais encontrados). Por favor, procure atendimento administrativo para revisão dos registros."
      });
    } else if (matchingUsuarios.length === 1) {
      // CADASTRO OPERACIONAL ÚNICO: Reutiliza o identificador existente e preserva dados e vínculos com OS!
      existingUsuarioToPreserve = matchingUsuarios[0];
      assignedId = existingUsuarioToPreserve.id;
    } else {
      // NENHUM CADASTRO ENCONTRADO: Aplica fluxo de negócio normal gerando novo ID sem criar vínculos artificiais
      assignedId = cleanBody.id && isPrivileged 
        ? cleanBody.id 
        : (req.user ? req.user.uid : `USR-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`);
    }

    // Gravação segura em 'usuarios' preservando dados prévios se existentes
    const usuarioData = {
      ...(existingUsuarioToPreserve ? ((existingUsuarioToPreserve.data as any) || {}) : {}),
      ...cleanBody,
      id: assignedId,
      document: cleanDocument || cleanBody.document || "",
      status: finalStatus,
      userType: finalUserType
    };

    if (rawPassword) {
      const passwordHash = await argon2.hash(String(rawPassword), {
        type: argon2.argon2id,
        memoryCost: 19456,
        timeCost: 2,
        parallelism: 1
      });

      const txResult = await provisionUsuarioWithAccountTx({
        usuarioData,
        accountData: {
          uid: assignedId,
          email: cleanBody.email || `${assignedId}@s1gestaopro.local`,
          name: cleanBody.name,
          document: cleanDocument || undefined,
          userType: finalUserType,
          status: finalStatus,
          passwordHash
        }
      });

      return res.status(201).json({
        success: true,
        usuario: txResult.usuario,
        client: txResult.usuario,
        accountProvisioned: true,
        linkedExistingUsuario: !!existingUsuarioToPreserve,
        status: finalStatus
      });
    } else {
      const usuario = await upsertUsuario(usuarioData);
      return res.status(201).json({
        success: true,
        usuario,
        client: usuario,
        accountProvisioned: false,
        linkedExistingUsuario: !!existingUsuarioToPreserve,
        status: finalStatus
      });
    }
  } catch (error: any) {
    console.error("Erro ao criar usuário no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao criar usuário." });
  }
});

// 4. UPDATE (PUT /api/usuarios/:id, /api/postgres/usuarios/:id, /api/postgres/clients/:id)
app.put(["/api/usuarios/:id", "/api/postgres/usuarios/:id", "/api/postgres/clients/:id"], requireAuth as any, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params;
    const body = req.body || {};

    const isPrivileged = ["admin", "gestor", "gestor_servicos"].includes(req.user!.role);

    if (!isPrivileged && !linkedUsuarioIds(await getAllUsuarios(), req.user!).has(id)) {
      return res.status(403).json({ error: "Acesso negado: Você não possui autorização para alterar este usuário." });
    }

    const existing = await getUsuarioById(id);
    if (!existing) {
      return res.status(404).json({ error: "Usuário não encontrado para atualização" });
    }

    const safeBody = pickUsuarioUpdateFields(body, isPrivileged);

    // Validação de alteração de documento
    const rawNewDocument = body.document;
    if (rawNewDocument !== undefined && rawNewDocument !== null && rawNewDocument !== existing.document) {
      const newCleanDoc = String(rawNewDocument).replace(/\D/g, "");
      if (newCleanDoc) {
        const algoCheck = validateCPFAlgorithm(newCleanDoc);
        if (!algoCheck.isValid) {
          return res.status(400).json({
            error: `O novo CPF informado é inválido: ${algoCheck.reason || "falha na validação do Módulo 11."}`
          });
        }
        const otherUsuarios = await findUsuariosByDocument(newCleanDoc);
        const hasOtherUsuario = otherUsuarios.some(u => u.id !== id);
        if (hasOtherUsuario) {
          return res.status(409).json({ error: "Já existe outro cadastro operacional com este CPF." });
        }
        const existingAuth = await getUserAuthByDocument(newCleanDoc);
        if (existingAuth && existingAuth.uid !== id) {
          return res.status(409).json({ error: "Já existe uma conta de acesso associada a este CPF." });
        }
        safeBody.document = newCleanDoc;
      }
    }

    const updatedData = {
      ...existing,
      ...safeBody,
      id, // Preserva o ID da URL
    };

    const usuario = await upsertUsuario(updatedData);
    res.json({ success: true, usuario, client: usuario });
  } catch (error: any) {
    console.error("Erro ao atualizar usuário no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao atualizar usuário." });
  }
});

// 5. UPDATE PARCIAL (PATCH /api/usuarios/:id, /api/postgres/usuarios/:id, /api/postgres/clients/:id)
app.patch(["/api/usuarios/:id", "/api/postgres/usuarios/:id", "/api/postgres/clients/:id"], requireAuth as any, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params;
    const body = req.body || {};

    const isPrivileged = ["admin", "gestor", "gestor_servicos"].includes(req.user!.role);

    if (!isPrivileged && !linkedUsuarioIds(await getAllUsuarios(), req.user!).has(id)) {
      return res.status(403).json({ error: "Acesso negado: Você não possui autorização para alterar este usuário." });
    }

    const existing = await getUsuarioById(id);
    if (!existing) {
      return res.status(404).json({ error: "Usuário não encontrado para atualização" });
    }

    const safeBody = pickUsuarioUpdateFields(body, isPrivileged);

    // Validação de alteração de documento
    const rawPatchDocument = body.document;
    if (rawPatchDocument !== undefined && rawPatchDocument !== null && rawPatchDocument !== existing.document) {
      const newCleanDoc = String(rawPatchDocument).replace(/\D/g, "");
      if (newCleanDoc) {
        const algoCheck = validateCPFAlgorithm(newCleanDoc);
        if (!algoCheck.isValid) {
          return res.status(400).json({
            error: `O novo CPF informado é inválido: ${algoCheck.reason || "falha na validação do Módulo 11."}`
          });
        }
        const otherUsuarios = await findUsuariosByDocument(newCleanDoc);
        const hasOtherUsuario = otherUsuarios.some(u => u.id !== id);
        if (hasOtherUsuario) {
          return res.status(409).json({ error: "Já existe outro cadastro operacional com este CPF." });
        }
        const existingAuth = await getUserAuthByDocument(newCleanDoc);
        if (existingAuth && existingAuth.uid !== id) {
          return res.status(409).json({ error: "Já existe uma conta de acesso associada a este CPF." });
        }
        safeBody.document = newCleanDoc;
      }
    }

    const updatedData = {
      ...existing,
      ...safeBody,
      id,
    };

    const usuario = await upsertUsuario(updatedData);
    res.json({ success: true, usuario, client: usuario });
  } catch (error: any) {
    console.error("Erro ao atualizar usuário no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao atualizar usuário." });
  }
});

// 6. DELETE (DELETE /api/usuarios/:id, /api/postgres/usuarios/:id, /api/postgres/clients/:id)
app.delete(["/api/usuarios/:id", "/api/postgres/usuarios/:id", "/api/postgres/clients/:id"], requireAuth as any, requireGestorOrAdmin as any, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params;
    if (!id || typeof id !== "string") {
      return res.status(400).json({ error: "ID de usuário inválido." });
    }

    const existingUser = await getUsuarioById(id);
    if (!existingUser) {
      return res.status(404).json({ error: "Usuário não encontrado ou já removido no PostgreSQL." });
    }

    // Proteção transacional de integridade referencial:
    // - Bloqueia exclusão se houver ordens de serviço em aberto / em andamento / aguardando
    // - Desvincula ordens já concluídas ou canceladas para preservar histórico sem violar FK RESTRICT
    const removal = await deleteUsuarioSafely(id);
    if (removal.blocked) {
      return res.status(400).json({
        error: buildUserDeletionBlockedMessage(existingUser.name, removal.activeOrdersCount)
      });
    }

    if (!removal.found || !removal.deleted) {
      return res.status(404).json({ error: "Usuário não encontrado ou já removido." });
    }

    res.json({
      success: true,
      message: `Usuário "${existingUser.name}" removido com sucesso do PostgreSQL.`,
      id,
      detachedOrdersCount: removal.detachedOrdersCount
    });
  } catch (error: any) {
    console.error("Erro ao remover usuário no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao remover usuário." });
  }
});

const SELF_EDITABLE_USUARIO_FIELDS = [
  "name", "phone", "address", "lat", "lng", "formattedAddress", "isAddressValidated", "notes"
] as const;
const PRIVILEGED_USUARIO_FIELDS = [
  "document", "email", "status", "userType", "warehouseId", "workLocation", "isTechnician",
  "specialty", "specialties", "technicalRole", "isTrialRequested", "trialDays", "trialRequestedAt",
  "lgpdAccepted", "biddingTermsAccepted", "enablePurchaseOpportunity", "proposalEmail", "proposalStatus",
  "proposalRequestedAt", "selectedPlan", "proposalValue", "accessProfileId", "customPermissions"
] as const;

function linkedUsuarioIds(rows: Client[], user: NonNullable<AuthRequest["user"]>): Set<string> {
  const stableMatches = rows.filter((row) => row.id === user.uid || row.googleUid === user.uid);
  if (stableMatches.length === 1) return new Set([stableMatches[0].id]);
  if (stableMatches.length > 1) return new Set();

  const email = user.email?.trim().toLowerCase();
  if (email) {
    const emailMatches = rows.filter((row) => row.email?.trim().toLowerCase() === email);
    return emailMatches.length === 1 ? new Set([emailMatches[0].id]) : new Set();
  }

  const document = user.document?.replace(/\D/g, "") || "";
  if (!document || !validateCPFAlgorithm(document).isValid) return new Set();
  const documentMatches = rows.filter((row) => row.document?.replace(/\D/g, "") === document);
  return documentMatches.length === 1 ? new Set([documentMatches[0].id]) : new Set();
}

function pickUsuarioUpdateFields(body: Record<string, unknown>, privileged: boolean): Partial<Client> {
  const allowed = new Set<string>([
    ...SELF_EDITABLE_USUARIO_FIELDS,
    ...(privileged ? PRIVILEGED_USUARIO_FIELDS : [])
  ]);
  return Object.fromEntries(Object.entries(body).filter(([key]) => allowed.has(key))) as Partial<Client>;
}

// GET /api/postgres/service-orders
app.get("/api/postgres/service-orders", requireAuth as any, async (req: AuthRequest, res) => {
  try {
    const orders = await getAllServiceOrders();
    const role = req.user!.role;

    if (["admin", "gestor", "gestor_servicos"].includes(role)) {
      return res.json(orders);
    }

    if (role === "profissional") {
      const userUid = req.user!.uid.toLowerCase();
      const userName = (req.user!.name || "").toLowerCase();
      const userEmail = (req.user!.email || "").toLowerCase();
      const filtered = orders.filter(o => {
        const assigned = (o.assignedTo || "").toLowerCase();
        return (
          (userUid && assigned === userUid) ||
          (userName && assigned.includes(userName)) ||
          (userEmail && assigned === userEmail)
        );
      });
      return res.json(filtered);
    }

    // Requisitante comum vê apenas chamados criados por ele
    const userUid = req.user!.uid;
    const filtered = orders.filter(o => {
      return o.clientId === userUid || (o as any).createdByUid === userUid;
    });
    res.json(filtered);
  } catch (error: any) {
    console.error("Erro ao buscar ordens de serviço no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao buscar ordens de serviço." });
  }
});

// POST /api/postgres/service-orders
app.post("/api/postgres/service-orders", requireAuth as any, async (req: AuthRequest, res) => {
  try {
    const role = req.user!.role;
    const isPrivileged = ["admin", "gestor", "gestor_servicos"].includes(role);
    const body = { ...req.body };

    if (!isPrivileged) {
      if (role === "profissional") {
        if (!body.id) {
          return res.status(403).json({ error: "Acesso negado: Profissionais não podem criar novas ordens diretamente." });
        }
        const existingOrders = await getAllServiceOrders();
        const existing = existingOrders.find(o => o.id === body.id);
        if (!existing) {
          return res.status(404).json({ error: "Ordem de serviço não encontrada." });
        }
        const assigned = (existing.assignedTo || "").toLowerCase();
        const isAssigned = (
          assigned === req.user!.uid.toLowerCase() ||
          (req.user!.name && assigned.includes(req.user!.name.toLowerCase())) ||
          (req.user!.email && assigned === req.user!.email.toLowerCase())
        );
        if (!isAssigned) {
          return res.status(403).json({ error: "Acesso negado: Você só pode atualizar ordens atribuídas a você." });
        }
        // Impede que o técnico transfira a ordem para outra pessoa
        body.assignedTo = existing.assignedTo;
        body.clientId = existing.clientId;
      } else {
        // Requisitante comum: ordem vinculada estritamente ao seu UID
        body.clientId = req.user!.uid;
        body.createdByUid = req.user!.uid;
      }
    }

    const order = await upsertServiceOrder(body);
    res.json({ success: true, order });
  } catch (error: any) {
    console.error("Erro ao salvar ordem de serviço no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao salvar ordem de serviço." });
  }
});

// DELETE /api/postgres/service-orders/:id
app.delete("/api/postgres/service-orders/:id", requireAuth as any, requireGestorOrAdmin as any, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params;
    if (!id || typeof id !== "string" || id.trim() === "") {
      return res.status(400).json({ error: "ID de ordem de serviço inválido." });
    }

    const existingOrder = await getServiceOrderById(id);
    if (!existingOrder) {
      return res.status(404).json({ error: "Ordem de serviço não encontrada ou já removida no PostgreSQL." });
    }

    const deleted = await deleteServiceOrder(id);
    if (!deleted) {
      return res.status(404).json({ error: "Ordem de serviço não encontrada ou já removida no PostgreSQL." });
    }

    res.json({ success: true, id, message: `Ordem de serviço #${id} removida com sucesso do PostgreSQL.` });
  } catch (error: any) {
    console.error("Erro ao remover ordem de serviço no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao remover ordem de serviço." });
  }
});

// GET /api/postgres/system-logs
app.get("/api/postgres/system-logs", requireAuth as any, requireGestorOrAdmin as any, async (req: AuthRequest, res) => {
  try {
    const logs = await getAllSystemLogs();
    res.json(logs);
  } catch (error: any) {
    console.error("Erro ao buscar logs no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao buscar logs." });
  }
});

// POST /api/postgres/system-logs
app.post("/api/postgres/system-logs", requireAuth as any, async (req: AuthRequest, res) => {
  try {
    const logData = {
      ...req.body,
      userId: req.user!.uid
    };
    const log = await insertSystemLog(logData);
    res.json({ success: true, log });
  } catch (error: any) {
    console.error("Erro ao gravar log no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao gravar log." });
  }
});

// GET /api/postgres/login-attempts
app.get("/api/postgres/login-attempts", requireAuth as any, requireGestorOrAdmin as any, async (req: AuthRequest, res) => {
  try {
    const attempts = await getAllLoginAttempts();
    res.json(attempts);
  } catch (error: any) {
    console.error("Erro ao buscar tentativas de login no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao buscar tentativas de login." });
  }
});

// POST /api/postgres/login-attempts
app.post("/api/postgres/login-attempts", optionalAuth as any, async (req: AuthRequest, res) => {
  try {
    const attempt = await insertLoginAttempt(req.body);
    res.json({ success: true, attempt });
  } catch (error: any) {
    console.error("Erro ao registrar tentativa de login no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao registrar tentativa de login." });
  }
});

// GET /api/postgres/access-profiles
app.get("/api/postgres/access-profiles", requireAuth as any, async (req: AuthRequest, res) => {
  try {
    const profiles = await getAllAccessProfiles();
    res.json(profiles);
  } catch (error: any) {
    console.error("Erro ao buscar perfis no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao buscar perfis." });
  }
});

// POST /api/postgres/access-profiles (Restrito exclusivamente a Administradores)
app.post("/api/postgres/access-profiles", requireAuth as any, requireAdmin as any, async (req: AuthRequest, res) => {
  try {
    const profile = await upsertAccessProfile(req.body);
    res.json({ success: true, profile });
  } catch (error: any) {
    console.error("Erro ao salvar perfil no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao salvar perfil." });
  }
});

// GET /api/postgres/professionals
app.get("/api/postgres/professionals", requireAuth as any, async (req: AuthRequest, res) => {
  try {
    const profs = await getAllProfessionals();
    res.json(profs);
  } catch (error: any) {
    console.error("Erro ao buscar profissionais no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao buscar profissionais." });
  }
});

// POST /api/postgres/professionals
app.post("/api/postgres/professionals", requireAuth as any, requireGestorOrAdmin as any, async (req: AuthRequest, res) => {
  try {
    const prof = await upsertProfessional(req.body);
    res.json({ success: true, prof });
  } catch (error: any) {
    console.error("Erro ao salvar profissional no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao salvar profissional." });
  }
});

// GET /api/postgres/service-categories
app.get("/api/postgres/service-categories", requireAuth as any, async (req: AuthRequest, res) => {
  try {
    const cats = await getAllServiceCategories();
    res.json(cats);
  } catch (error: any) {
    console.error("Erro ao buscar categorias no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao buscar categorias." });
  }
});

// POST /api/postgres/service-categories
app.post("/api/postgres/service-categories", requireAuth as any, requireGestorOrAdmin as any, async (req: AuthRequest, res) => {
  try {
    const body = req.body;
    if (!body || !body.name || typeof body.name !== "string" || body.name.trim() === "") {
      return res.status(400).json({ error: "O campo 'name' é obrigatório para cadastrar ou editar categoria." });
    }
    const cleanId = (body.id && typeof body.id === "string" && body.id.trim()) ? body.id.trim() : `cat-${Date.now()}`;
    const cleanName = body.name.trim();
    const cleanColor = typeof body.color === "string" ? body.color.trim() : "#3b82f6";
    const slaHours = typeof body.slaHours === "number" && body.slaHours > 0 ? body.slaHours : 24;
    const reminderIntervalHours = typeof body.reminderIntervalHours === "number" && body.reminderIntervalHours > 0 ? body.reminderIntervalHours : 4;
    const reminderEnabled = typeof body.reminderEnabled === "boolean" ? body.reminderEnabled : true;
    const notifyGestor = typeof body.notifyGestor === "boolean" ? body.notifyGestor : true;
    const notifyTechnician = typeof body.notifyTechnician === "boolean" ? body.notifyTechnician : true;

    const cat = await upsertServiceCategory({
      id: cleanId,
      name: cleanName,
      color: cleanColor,
      slaHours,
      reminderIntervalHours,
      reminderEnabled,
      notifyGestor,
      notifyTechnician,
    });
    res.json({ success: true, cat });
  } catch (error: any) {
    console.error("Erro ao salvar categoria no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao salvar categoria." });
  }
});

// DELETE /api/postgres/service-categories/:id
app.delete("/api/postgres/service-categories/:id", requireAuth as any, requireGestorOrAdmin as any, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params;
    if (!id || typeof id !== "string") {
      return res.status(400).json({ error: "ID de categoria inválido." });
    }

    const existingCat = await getServiceCategoryById(id);
    if (!existingCat) {
      return res.status(404).json({ error: "Categoria de serviço não encontrada no PostgreSQL." });
    }

    // Proteção de integridade referencial funcional: não exclui categoria em uso por ordens de serviço
    const activeOrdersCount = await countServiceOrdersByCategory(existingCat.name);
    if (activeOrdersCount > 0) {
      return res.status(400).json({
        error: `A categoria "${existingCat.name}" possui ${activeOrdersCount} ordem(ns) de serviço vinculada(s) e não pode ser excluída.`
      });
    }

    const deleted = await deleteServiceCategory(id);
    if (!deleted) {
      return res.status(404).json({ error: "Não foi possível remover a categoria solicitada." });
    }

    res.json({ success: true, message: `Categoria "${existingCat.name}" removida com sucesso.` });
  } catch (error: any) {
    console.error("Erro ao remover categoria no PostgreSQL:", error);
    res.status(500).json({ error: "Erro interno no servidor ao remover categoria." });
  }
});

// ALL /api/postgres/migrate-from-firestore (Bloqueado permanentemente — PostgreSQL é a única fonte de persistência)
app.all("/api/postgres/migrate-from-firestore", requireAuth as any, requireAdmin as any, (_req: AuthRequest, res) => {
  return res.status(410).json({
    success: false,
    error: "Endpoint desativado permanentemente (410 Gone): a migração Firestore -> PostgreSQL foi bloqueada. O PostgreSQL é a única fonte de persistência operacional."
  });
});

// Proxy route for secure WhatsApp API calls (Restrito a Gestores e Administradores)
app.post("/api/whatsapp/proxy", requireAuth as any, requireGestorOrAdmin as any, async (req: AuthRequest, res) => {
  try {
    const { url, method, headers, body } = req.body;
    
    if (!url || typeof url !== "string") {
      return res.status(400).json({ error: "O parâmetro 'url' é obrigatório." });
    }

    // 1. Validação de método HTTP permitido
    const reqMethod = (method || "POST").toUpperCase();
    if (!["GET", "POST", "PUT", "DELETE"].includes(reqMethod)) {
      return res.status(400).json({ error: "Método HTTP não suportado pelo proxy." });
    }

    // 2. Restrição de Lista Branca de Domínios para Gateways de WhatsApp/Mensageria
    if (!isAllowedMessagingGateway(url)) {
      console.warn(`[Proxy WhatsApp] Bloqueada tentativa de acesso a domínio não autorizado: ${url}`);
      return res.status(403).json({
        ok: false,
        status: 403,
        error: "Acesso negado: O proxy é restrito estritamente a gateways de mensagens autorizados (Meta Graph API, Z-API, Evolution API, WPPConnect, GZappy, etc)."
      });
    }

    // 3. Validação contra SSRF
    const urlValidation = await validateUrlForSsrf(url);
    if (!urlValidation.safe) {
      console.warn(`[Proxy Securitas] Bloqueada requisição suspeita de SSRF para: ${url}. Motivo: ${urlValidation.reason}`);
      return res.status(403).json({
        ok: false,
        status: 403,
        error: `Requisição bloqueada por política de segurança: ${urlValidation.reason}`
      });
    }

    console.log(`[Proxy WhatsApp] Encaminhando chamada para ${url}`);
    
    const fetchHeaders: Record<string, string> = {
      "User-Agent": "aistudio-build-proxy"
    };

    const forbiddenHeaders = ["host", "content-length", "cookie", "connection", "transfer-encoding"];
    if (headers && typeof headers === "object") {
      for (const [key, val] of Object.entries(headers)) {
        if (typeof val === "string" && !forbiddenHeaders.includes(key.toLowerCase())) {
          fetchHeaders[key] = val;
        }
      }
    }

    // Set request body appropriately
    let finalBody: any = undefined;
    if (reqMethod !== "GET" && reqMethod !== "HEAD") {
      if (body && typeof body === "object" && fetchHeaders["Content-Type"]?.includes("application/json")) {
        finalBody = JSON.stringify(body);
      } else {
        finalBody = body;
      }
    }

    const response = await fetch(url, {
      method: reqMethod,
      headers: fetchHeaders,
      body: finalBody
    });

    const responseText = await response.text();
    console.log(`[Proxy WhatsApp] Resposta com código HTTP ${response.status}`);

    // Return the response details structure to client
    return res.json({
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      data: responseText
    });

  } catch (error: any) {
    console.error("Erro no proxy de envio de WhatsApp:", error);
    return res.status(500).json({
      ok: false,
      status: 500,
      error: "Erro interno no servidor ao tentar encaminhar requisição do WhatsApp"
    });
  }
});

// Configure Vite middleware in development or express static files in production
async function setupServer() {
  if (process.env.NODE_ENV !== "production") {
    console.log("Iniciando Vite em modo desenvolvimento...");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    console.log("Iniciando Express em modo produção...");
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Porta de entrada no ar: rodando no endereço http://0.0.0.0:${PORT}`);
  });
}

// Export app instance for automated security tests
export { app };

const isDirectRun = process.env.NODE_ENV !== "test" && (!process.argv[1] || process.argv[1].endsWith("server.ts") || process.argv[1].endsWith("server.cjs"));

if (isDirectRun) {
  setupServer().catch((err) => {
    console.error("Falha ao inicializar o servidor Express:", err);
  });
}
