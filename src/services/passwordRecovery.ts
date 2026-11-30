import { validateCPFAlgorithm } from "../utils/cpfValidator.ts";

/** Registers an assisted recovery request without handling OTPs or passwords in the browser. */
export async function requestPasswordRecovery(
  cpfInput: string,
  fetcher: typeof fetch = fetch
): Promise<string> {
  const document = (cpfInput || "").replace(/\D/g, "");
  const cpfCheck = validateCPFAlgorithm(document);
  if (!cpfCheck.isValid) {
    throw new Error(cpfCheck.reason || "Informe um CPF válido.");
  }

  const response = await fetcher("/api/auth/request-activation", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ document }),
  });
  const result = await response.json().catch(() => ({} as { message?: string }));

  if (!response.ok) {
    throw new Error(result.message || "Não foi possível registrar a solicitação.");
  }

  return result.message || "Solicitação registrada. Procure a Administração para concluir a recuperação.";
}
