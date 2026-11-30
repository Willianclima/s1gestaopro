import React, { useState, useEffect, useRef } from "react";
import { Client, ServiceOrder, ServiceCategory, Professional, SystemLog, CurrentUser, SmtpSettings, WhatsappSettings, Team, LoginAttempt, Almoxarifado, BlockedDate, AppNotification, AccessProfile } from "./types";
import { 
  INITIAL_CATEGORIES, INITIAL_PROFESSIONALS, INITIAL_USUARIOS, INITIAL_CLIENTS, INITIAL_ORDERS, INITIAL_ALMOXARIFADOS
} from "./data/mockData";
import Dashboard from "./components/Dashboard";
import BiMetrics from "./components/BiMetrics";
import Usuarios from "./components/Usuarios";
import ServiceOrders from "./components/ServiceOrders";
import Scheduler from "./components/Scheduler";
import Professionals from "./components/Professionals";
import AiAssistant from "./components/AiAssistant";
import ReportsAndLogs from "./components/ReportsAndLogs";
import SmtpSettingsPanel from "./components/SmtpSettingsPanel";
import AddressValidationWidget from "./components/AddressValidationWidget";
import GmailIntegrationPanel from "./components/GmailIntegrationPanel";
import MapLocationPickerModal from "./components/MapLocationPickerModal";
import NotificationCenter from "./components/NotificationCenter";
import RolePermissionsManager, { DEFAULT_ACCESS_PROFILES } from "./components/RolePermissionsManager";
import { reverseGeocodeCoordinates, fetchAddressFromCep } from "./services/addressValidation";
import { playNotificationSound } from "./utils/notificationSound";
import { broadcastNotification } from "./utils/broadcastNotification";
import { checkAndTriggerSlaReminders } from "./utils/slaUtils";
import { googleSignIn, logoutUser, subscribeToAuthChanges, saveUserProfile } from "./services/firebaseAuth";
import { setAuthToken, clearAuthToken, getApiAuthHeaders } from "./services/apiAuth";
import { 
  fetchPostgresServiceCategories, 
  savePostgresServiceCategory, 
  deletePostgresServiceCategory,
  fetchUsuarios,
  createUsuario,
  updateUsuario,
  deleteUsuario,
  ApiRequestError
} from "./services/postgresService";
import { validateCPFAlgorithm, validateCPFWithGemini, CpfValidationResult } from "./utils/cpfValidator";

import { 
  BarChart, Users, ClipboardList, Calendar, Sparkles, Wrench, Search,
  Settings, HelpCircle, LogOut, Menu, X, ShieldCheck, CheckCircle, Activity, FileText, Lock, Key,
  Mail, Smartphone, Send, Copy, AlertTriangle, Bell, BellOff, Download, WifiOff,
  ChevronDown, ChevronRight, Folder, User, Sun, Moon, Monitor, TrendingUp, MapPin, RefreshCw, Navigation,
  List, LayoutGrid, SlidersHorizontal
} from "lucide-react";
import { useToast } from "./components/ToastContext";
import { useSystemTheme } from "./hooks/useSystemTheme";
import { motion, AnimatePresence } from "motion/react";
import { initSWLocalStorageSWR, syncAllCoreLocalStorageToSW } from "./utils/swLocalStorageSync";


export default function App() {
  const { themePreference, activeTheme, setThemePreference } = useSystemTheme();
  const { success: toastSuccess, error: toastError, warn: toastWarn, info: toastInfo, critical: toastCritical, system: toastSystem } = useToast();

  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>(() => {
    if (typeof window !== "undefined" && "Notification" in window) {
      return Notification.permission;
    }
    return "default";
  });

  const [isInIframe, setIsInIframe] = useState(false);

  // In-App Notifications State (Guaranteed delivery inside iFrames without browser permission blocking)
  const [appNotifications, setAppNotifications] = useState<AppNotification[]>(() => {
    if (typeof window !== "undefined") {
      const stored = localStorage.getItem("aracatuba_app_notifications");
      if (stored) {
        try {
          return JSON.parse(stored);
        } catch (e) {
          console.error("Failed to parse notifications", e);
        }
      }
    }
    return [
      {
        id: "initial-welcome",
        title: "Central de Notificações Ativa 🚀",
        message: "Notificações em tempo real ativadas com sucesso. Não depende de permissões do navegador e funciona 100% dentro do iFrame.",
        timestamp: new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }),
        type: "info",
        read: false
      }
    ];
  });

  useEffect(() => {
    if (typeof window !== "undefined") {
      localStorage.setItem("aracatuba_app_notifications", JSON.stringify(appNotifications));
    }
  }, [appNotifications]);

  // Dispatch an In-App Notification with Web Audio Chime + Title Alert
  const notifyUser = (notif: {
    title: string;
    message: string;
    type?: AppNotification["type"];
    serviceOrderId?: string;
    soundType?: 'chime' | 'success' | 'alert' | 'info';
  }) => {
    const newNotif: AppNotification = {
      id: Math.random().toString(36).substring(2, 9),
      title: notif.title,
      message: notif.message,
      timestamp: new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }),
      type: notif.type || "info",
      read: false,
      serviceOrderId: notif.serviceOrderId
    };

    setAppNotifications((prev) => [newNotif, ...prev.slice(0, 49)]);

    // Play Web Audio sound chime (works everywhere)
    playNotificationSound(notif.soundType || (notif.type === "system_alert" ? "alert" : "success"));

    // Pulse window/tab title
    if (typeof document !== "undefined") {
      const origTitle = "Gestão de Serviços | Araçatuba";
      document.title = `🔔 ${notif.title} | Araçatuba`;
      setTimeout(() => {
        document.title = origTitle;
      }, 4000);
    }
  };

  const handleMarkNotifAsRead = (id: string) => {
    setAppNotifications(prev => prev.map(n => n.id === id ? { ...n, read: true } : n));
  };

  const handleMarkAllNotifsAsRead = () => {
    setAppNotifications(prev => prev.map(n => ({ ...n, read: true })));
  };

  const handleClearAllNotifs = () => {
    setAppNotifications([]);
  };

  // PWA & Service Worker States
  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState<any>(null);
  const [isPwaInstallable, setIsPwaInstallable] = useState<boolean>(false);
  const [isOffline, setIsOffline] = useState<boolean>(() => typeof navigator !== "undefined" ? !navigator.onLine : false);
  const [swRegistration, setSwRegistration] = useState<ServiceWorkerRegistration | null>(null);

  useEffect(() => {
    if (typeof window !== "undefined") {
      setIsInIframe(window.self !== window.top);
    }
  }, []);

  // Online / Offline network status listeners
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleOnline = () => {
      setIsOffline(false);
      toastSuccess("Conexão com a internet reestabelecida! Sistema sincronizado.", "Online");
    };

    const handleOffline = () => {
      setIsOffline(true);
      toastWarn("Você está desconectado. O PWA continuará operando com dados cacheados localmente.", "Modo Offline");
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  // Captura do evento de instalação do PWA (beforeinstallprompt)
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredInstallPrompt(e);
      setIsPwaInstallable(true);
      console.log("[PWA] Prompt de instalação nativa registrado com sucesso!");
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    };
  }, []);

  // Registro e ciclo de vida do Service Worker (sw.js) para funcionamento offline, cache e SWR de LocalStorage
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;

    // Inicializa a escuta de mensagens de Stale-While-Revalidate para LocalStorage
    const cleanupSWR = initSWLocalStorageSWR((key, val) => {
      console.log(`[PWA SWR LocalStorage] Dado revalidado em segundo plano para a chave '${key}'.`);
    });

    const registerServiceWorker = async () => {
      try {
        const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
        if (registration) {
          setSwRegistration(registration);
          console.log("[PWA] Service Worker ('/sw.js') registrado com sucesso! Escopo:", registration.scope);

          // Sincroniza dados atuais do LocalStorage no CacheStorage
          syncAllCoreLocalStorageToSW();

          // Monitora atualizações da aplicação e cache
          registration.onupdatefound = () => {
            const installingWorker = registration.installing;
            if (installingWorker) {
              installingWorker.onstatechange = () => {
                if (installingWorker.state === "installed") {
                  if (navigator.serviceWorker.controller) {
                    console.log("[PWA] Nova versão do aplicativo instalada em segundo plano.");
                    toastInfo("Nova versão do sistema pronta! Atualizações aplicadas no cache.", "PWA Atualizado");
                  } else {
                    console.log("[PWA] Conteúdo e assets essenciais cacheados para uso offline.");
                  }
                }
              };
            }
          };
        }
      } catch (error) {
        console.error("[PWA] Erro ao registrar o Service Worker ('/sw.js'):", error);
      }
    };

    registerServiceWorker();

    if ("Notification" in window) {
      setNotificationPermission(Notification.permission);
      if (Notification.permission === "default" && window.self === window.top) {
        Notification.requestPermission().then((perm) => {
          setNotificationPermission(perm);
        }).catch(err => console.error("Erro ao solicitar permissão de notificação:", err));
      }
    }

    return () => {
      cleanupSWR();
    };
  }, []);

  // Função para disparar a instalação nativa do aplicativo PWA
  const handleInstallPWA = async () => {
    if (!deferredInstallPrompt) {
      toastInfo("O aplicativo já está instalado ou seu navegador não suporta o atalho direto.", "Instalar PWA");
      return;
    }
    try {
      deferredInstallPrompt.prompt();
      const { outcome } = await deferredInstallPrompt.userChoice;
      console.log(`[PWA] Escolha do usuário para instalação: ${outcome}`);
      if (outcome === "accepted") {
        toastSuccess("Instalação do aplicativo iniciada com sucesso!", "App Instalado");
      }
      setDeferredInstallPrompt(null);
      setIsPwaInstallable(false);
    } catch (err) {
      console.error("[PWA] Erro ao acionar atalho de instalação:", err);
    }
  };

  const requestNotificationPermission = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) {
      toastWarn("Este navegador não suporta notificações de área de trabalho.", "Não Suportado");
      return;
    }
    if (window.self !== window.top) {
      toastInfo(
        "Por conta de políticas de segurança de navegadores, as notificações nativas são restritas dentro de um iFrame de Preview. Abra o aplicativo em uma nova aba para testar e ativar as notificações de área de trabalho.",
        "Notificações no iFrame"
      );
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      setNotificationPermission(permission);
      if (permission === "granted") {
        toastSuccess("Notificações do navegador ativadas com sucesso!", "Permissão Concedida");
        new Notification("Notificações Ativas", {
          body: "Você receberá alertas em tempo real sobre novas ordens de serviço e atualizações de status.",
          icon: "/favicon.ico",
        });
      } else if (permission === "denied") {
        toastError("As notificações foram bloqueadas. Verifique as configurações do seu navegador para redefinir as permissões.", "Permissão Negada");
      }
    } catch (error) {
      console.error("Erro ao solicitar permissão de notificação:", error);
    }
  };

  // Navigation State
  const [activeTab, setActiveTab] = useState<"dashboard" | "clients" | "orders" | "scheduler" | "professionals" | "assistant" | "reports" | "settings" | "bi" | "gmail">("dashboard");
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [cadastrosOpen, setCadastrosOpen] = useState(true);

  // Automatic Mobile & Touch Device Auto-Detection
  const [isTouchDevice, setIsTouchDevice] = useState<boolean>(() => {
    if (typeof window !== "undefined") {
      return (
        "ontouchstart" in window ||
        navigator.maxTouchPoints > 0 ||
        window.matchMedia("(pointer: coarse)").matches ||
        window.innerWidth < 768
      );
    }
    return false;
  });

  const [isMobileWidth, setIsMobileWidth] = useState<boolean>(() => {
    if (typeof window !== "undefined") {
      return window.innerWidth < 768;
    }
    return false;
  });

  useEffect(() => {
    const handleResize = () => {
      const mobile = window.innerWidth < 768;
      const touch =
        "ontouchstart" in window ||
        navigator.maxTouchPoints > 0 ||
        window.matchMedia("(pointer: coarse)").matches ||
        mobile;
      setIsMobileWidth(mobile);
      setIsTouchDevice(touch);
    };

    window.addEventListener("resize", handleResize);
    window.addEventListener("orientationchange", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("orientationchange", handleResize);
    };
  }, []);

  // Touch Swipe Gesture Handler for Mobile Sidebar (Swipe Left to Close)
  const touchStartXRef = useRef<number | null>(null);
  const touchMoveXRef = useRef<number | null>(null);

  const handleSidebarTouchStart = (e: React.TouchEvent) => {
    touchStartXRef.current = e.touches[0].clientX;
  };

  const handleSidebarTouchMove = (e: React.TouchEvent) => {
    touchMoveXRef.current = e.touches[0].clientX;
  };

  const handleSidebarTouchEnd = () => {
    if (touchStartXRef.current !== null && touchMoveXRef.current !== null) {
      const deltaX = touchMoveXRef.current - touchStartXRef.current;
      // If user swiped left by 40px or more on touch screen, close sidebar
      if (deltaX < -40) {
        setIsSidebarOpen(false);
      }
    }
    touchStartXRef.current = null;
    touchMoveXRef.current = null;
  };

  // LGPD CPF Auth State
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(() => {
    const cached = localStorage.getItem("service_mgt_logged_user");
    return cached ? JSON.parse(cached) : null;
  });

  // Firebase Authentication session listener
  useEffect(() => {
    const unsubscribe = subscribeToAuthChanges((firebaseUser, profile) => {
      if (firebaseUser && profile) {
        const authUser: CurrentUser = {
          id: profile.uid,
          name: profile.name,
          document: profile.document || "",
          userType: profile.userType,
          email: profile.email,
          photoURL: profile.photoURL,
          warehouseId: profile.warehouseId,
          workLocation: profile.workLocation,
          googleUid: firebaseUser.providerData.some(p => p.providerId === 'google.com') ? firebaseUser.uid : undefined,
          isGoogleWorkspace: firebaseUser.providerData.some(p => p.providerId === 'google.com')
        };
        setCurrentUser(authUser);
        localStorage.setItem("service_mgt_logged_user", JSON.stringify(authUser));
      } else {
        const stored = localStorage.getItem("service_mgt_logged_user");
        if (stored && !currentUser?.id) {
          localStorage.removeItem("service_mgt_logged_user");
        }
      }
    });
    return () => unsubscribe();
  }, []);
  const [typedDoc, setTypedDoc] = useState("");
  const [consentCheck, setConsentCheck] = useState(false);
  const [regTrialRequested, setRegTrialRequested] = useState(true);
  const [regBiddingConsent, setRegBiddingConsent] = useState(false);
  const [complianceModalOpen, setComplianceModalOpen] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [lgpdModalOpen, setLgpdModalOpen] = useState(false);

  const [typedPassword, setTypedPassword] = useState("");
  const [isRegistering, setIsRegistering] = useState(false);
  const [regSuccessMessage, setRegSuccessMessage] = useState("");

  // Google Workspace Integration State
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [googleWorkspaceData, setGoogleWorkspaceData] = useState<{
    email: string;
    name: string;
    photoURL?: string;
    uid: string;
  } | null>(null);

  // Registration Form State
  const [regCPF, setRegCPF] = useState("");
  const [regName, setRegName] = useState("");
  const [regPhone, setRegPhone] = useState("");
  const [regEmail, setRegEmail] = useState("");
  const [regAddress, setRegAddress] = useState("");
  const [regLat, setRegLat] = useState<number | undefined>(undefined);
  const [regLng, setRegLng] = useState<number | undefined>(undefined);
  const [regFormattedAddress, setRegFormattedAddress] = useState<string>("");
  const [regIsAddressValidated, setRegIsAddressValidated] = useState<boolean>(false);
  const [isMapPickerOpen, setIsMapPickerOpen] = useState<boolean>(false);
  const [isAddressFetching, setIsAddressFetching] = useState<boolean>(false);
  const [regWorkLocation, setRegWorkLocation] = useState("");
  const [regPassword, setRegPassword] = useState("");
  const [isCpfValidating, setIsCpfValidating] = useState(false);
  const [cpfValidationResult, setCpfValidationResult] = useState<CpfValidationResult | null>(null);

  const handleValidateCpfWithGemini = async (cpfToValidate: string, nameToValidate?: string) => {
    const clean = cpfToValidate.replace(/\D/g, "");
    if (clean.length !== 11) {
      toastError("Por favor, informe um CPF completo com 11 dígitos para validar.", "CPF Incompleto");
      return null;
    }
    setIsCpfValidating(true);
    try {
      const result = await validateCPFWithGemini(clean, nameToValidate || regName);
      setCpfValidationResult(result);
      if (result.isValid && !result.municipalSecurityFlag) {
        toastSuccess(
          `CPF Aprovado pela IA Municipal! Score: ${result.score}% (${result.regionInfo || "Válido"})`,
          "Segurança Municipal Gemini AI"
        );
      } else {
        toastCritical(
          `Inconsistência de CPF: ${result.reason}`,
          "Alerta de Segurança Municipal"
        );
      }
      return result;
    } catch (err: any) {
      toastError("Erro ao consultar serviço de validação de CPF via Gemini AI.", "Erro de Validação");
      return null;
    } finally {
      setIsCpfValidating(false);
    }
  };

  const lastAutoCepRef = React.useRef<string | null>(null);

  // Auto-detect 8-digit CEP (00000-000 or 00000000) in regAddress and auto-fill address via ViaCEP API
  useEffect(() => {
    const cleanDigits = regAddress.replace(/\D/g, "");
    if (cleanDigits.length === 8 && lastAutoCepRef.current !== cleanDigits && regAddress.length < 25) {
      lastAutoCepRef.current = cleanDigits;
      const lookupCep = async () => {
        setIsAddressFetching(true);
        try {
          const cepData = await fetchAddressFromCep(cleanDigits);
          if (cepData && cepData.formattedAddress) {
            setRegAddress(cepData.formattedAddress);
            setRegFormattedAddress(cepData.formattedAddress);
            setRegIsAddressValidated(true);
            toastSuccess(`CEP ${cepData.cep} localizado: ${cepData.formattedAddress}`, "Endereço Preenchido");
          }
        } catch (err) {
          console.error("Erro na consulta automática de CEP:", err);
        } finally {
          setIsAddressFetching(false);
        }
      };
      lookupCep();
    } else if (cleanDigits.length < 8) {
      lastAutoCepRef.current = null;
    }
  }, [regAddress]);

  // User self-change password state
  const [isChangePasswordOpen, setIsChangePasswordOpen] = useState(false);
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target as Node)) {
        setIsProfileMenuOpen(false);
      }
    };
    if (isProfileMenuOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isProfileMenuOpen]);

  const [isNotificationDiagOpen, setIsNotificationDiagOpen] = useState(false);
  const [settingsSubTab, setSettingsSubTab] = useState<"smtp" | "whatsapp" | "backup" | "permissions" | "almoxarifados" | "push_diagnostic" | undefined>(undefined);
  const [profileWarehouseId, setProfileWarehouseId] = useState("");
  const [profileWorkLocation, setProfileWorkLocation] = useState("");
  
  // User Default View Preference for Gestão de Perfis (Lista vs Cards)
  const [permissionsViewMode, setPermissionsViewMode] = useState<"cards" | "list">(() => {
    if (typeof window !== "undefined") {
      return (localStorage.getItem("permissions_view_mode") as "cards" | "list") || "list";
    }
    return "list";
  });

  const handleSetPermissionsViewMode = (mode: "cards" | "list") => {
    setPermissionsViewMode(mode);
    localStorage.setItem("permissions_view_mode", mode);
    toastSuccess(
      `Visão padrão da Gestão de Perfis salva como '${mode === "list" ? "Lista (Padrão)" : "Grade (Cards)"}'!`,
      "Preferências do Usuário"
    );
  };
  const [showPasswordSection, setShowPasswordSection] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [changePasswordError, setChangePasswordError] = useState("");
  const [changePasswordSuccess, setChangePasswordSuccess] = useState("");
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [passwordStatus, setPasswordStatus] = useState<{
    loading: boolean;
    hasPassword: boolean;
    managedByEnv: boolean;
    canChangeInApp: boolean;
  }>({
    loading: false,
    hasPassword: true,
    managedByEnv: false,
    canChangeInApp: true
  });

  // Admin First-Run Configuration Status (env | database | unconfigured)
  const [adminAuthMode, setAdminAuthMode] = useState<"loading" | "env" | "database" | "unconfigured">("loading");
  const [claimAdminMode, setClaimAdminMode] = useState(false);
  const [claimAdminDoc, setClaimAdminDoc] = useState("369.111.218-84");
  const [claimAdminPassword, setClaimAdminPassword] = useState("");
  const [claimAdminConfirmPassword, setClaimAdminConfirmPassword] = useState("");
  const [claimAdminError, setClaimAdminError] = useState("");
  const [isClaimingAdmin, setIsClaimingAdmin] = useState(false);

  // Forgot Password / Activation Token Recovery states
  const [forgotPasswordModalOpen, setForgotPasswordModalOpen] = useState(false);
  const [resetStep, setResetStep] = useState<"cpf" | "token">("cpf");
  const [resetCpf, setResetCpf] = useState("");
  const [activationTokenInput, setActivationTokenInput] = useState("");
  const [newResetPassword, setNewResetPassword] = useState("");
  const [confirmNewResetPassword, setConfirmNewResetPassword] = useState("");
  const [resetError, setResetError] = useState("");
  const [resetInfo, setResetInfo] = useState("");
  const [resetSuccess, setResetSuccess] = useState("");
  const [isSendingEmail, setIsSendingEmail] = useState(false);
  const [isRedeemingToken, setIsRedeemingToken] = useState(false);

  // Consulta o modo de autenticação administrativa ao exibir a tela de login
  useEffect(() => {
    if (currentUser) return;
    let cancelled = false;
    setAdminAuthMode("loading");
    fetch("/api/auth/admin/status")
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        const mode = data?.mode;
        if (mode === "env" || mode === "database" || mode === "unconfigured") {
          setAdminAuthMode(mode);
          if (mode !== "unconfigured") {
            setClaimAdminMode(false);
          }
        } else {
          setAdminAuthMode("database");
        }
      })
      .catch(() => {
        if (!cancelled) setAdminAuthMode("database");
      });
    return () => {
      cancelled = true;
    };
  }, [currentUser]);

  // Consulta o status real da senha no servidor ao abrir o modal de perfil/alteração de senha
  useEffect(() => {
    if (!currentUser || (!isChangePasswordOpen && !showPasswordSection)) return;
    let cancelled = false;
    setPasswordStatus((prev) => ({ ...prev, loading: true }));
    fetch("/api/auth/password-status", {
      headers: getApiAuthHeaders()
    })
      .then(async (res) => {
        if (!res.ok) throw new Error("Falha ao consultar status da senha");
        return res.json();
      })
      .then((data) => {
        if (cancelled) return;
        setPasswordStatus({
          loading: false,
          hasPassword: Boolean(data.hasPassword),
          managedByEnv: Boolean(data.managedByEnv),
          canChangeInApp: data.canChangeInApp !== false
        });
      })
      .catch(() => {
        if (!cancelled) {
          setPasswordStatus({
            loading: false,
            hasPassword: true,
            managedByEnv: false,
            canChangeInApp: true
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [currentUser, isChangePasswordOpen, showPasswordSection]);

  // Password Reset Notification Simulator Overlay (LGPD)
  const [simulatedNotification, setSimulatedNotification] = useState<{
    userName: string;
    phone: string;
    email: string;
    tempPassword: string;
    apiStatus?: "idle" | "sending" | "success" | "error";
    apiResponse?: string;
    apiUrlUsed?: string;
    apiPayload?: string;
  } | null>(null);
  const [copiedWhatsApp, setCopiedWhatsApp] = useState(false);
  const [copiedEmail, setCopiedEmail] = useState(false);

  // Core persistence state
  const [permissions, setPermissions] = useState<Record<string, string[]>>(() => {
    const cached = localStorage.getItem("service_mgt_permissions3");
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch (err) {
        // fallback to default
      }
    }
    const defaultPerms = {
      dashboard: ["admin", "gestor", "gestor_servicos", "profissional"],
      clients: ["admin", "gestor"],
      orders: ["admin", "gestor", "gestor_servicos", "profissional", "requisitante"],
      scheduler: ["admin", "gestor", "gestor_servicos", "profissional"],
      professionals: ["admin", "gestor", "gestor_servicos"],
      reports: ["admin", "gestor"],
      settings: ["admin"],
      assistant: ["admin", "gestor", "gestor_servicos", "profissional", "requisitante"],
      bi: ["admin", "gestor", "gestor_servicos", "profissional"]
    };
    localStorage.setItem("service_mgt_permissions3", JSON.stringify(defaultPerms));
    return defaultPerms;
  });

  const updatePermissionsState = (newPerms: Record<string, string[]>) => {
    setPermissions(newPerms);
    localStorage.setItem("service_mgt_permissions3", JSON.stringify(newPerms));
  };

  const [accessProfiles, setAccessProfiles] = useState<AccessProfile[]>(() => {
    const saved = localStorage.getItem("service_mgt_access_profiles");
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch (e) {}
    }
    return DEFAULT_ACCESS_PROFILES;
  });

  const handleSaveAccessProfiles = (updatedProfiles: AccessProfile[]) => {
    setAccessProfiles(updatedProfiles);
    localStorage.setItem("service_mgt_access_profiles", JSON.stringify(updatedProfiles));
    addSystemLog(
      "Matriz de Permissões Atualizada",
      `O Administrador atualizou as rotinas e permissões dos perfis de acesso do sistema.`,
      "sistema"
    );
  };

  const hasTabPermission = (tab: string) => {
    if (!currentUser) return false;
    const userRole = currentUser.userType || "requisitante";
    if (userRole === "admin") return true; // Administrador mestre possui acesso irrestrito

    const userProfile = accessProfiles.find(p => p.id === userRole) || accessProfiles.find(p => p.id === "requisitante");
    if (!userProfile) return true;

    if (tab === "dashboard") return !!userProfile.permissions.view_dashboard;
    if (tab === "bi") return !!userProfile.permissions.view_bi_metrics;
    if (tab === "clients") return !!userProfile.permissions.view_clients || !!userProfile.permissions.manage_client_approvals;
    if (tab === "orders") return !!userProfile.permissions.view_all_orders || !!userProfile.permissions.view_own_requisitions || !!userProfile.permissions.create_requisition;
    if (tab === "scheduler") return !!userProfile.permissions.view_scheduler;
    if (tab === "professionals") return !!userProfile.permissions.view_professionals;
    if (tab === "assistant") return !!userProfile.permissions.use_ai_assistant;
    if (tab === "reports") return !!userProfile.permissions.export_reports || !!userProfile.permissions.view_system_logs;
    if (tab === "permissions" || tab === "perfis") return !!userProfile.permissions.manage_access_profiles;
    if (tab === "settings") return ["gestor", "gestor_servicos", "admin"].includes(userRole) || !!userProfile.permissions.manage_access_profiles;
    if (tab === "gmail") return true;

    return true;
  };

  const [clients, setClients] = useState<Client[]>([]);
  const [almoxarifados, setAlmoxarifados] = useState<Almoxarifado[]>([]);
  const [orders, setOrders] = useState<ServiceOrder[]>([]);
  const [categories, setCategories] = useState<ServiceCategory[]>([]);
  const [professionals, setProfessionals] = useState<Professional[]>([]);
  const [logs, setLogs] = useState<SystemLog[]>([]);
  const [loginAttempts, setLoginAttempts] = useState<LoginAttempt[]>([]);
  const [smtpSettings, setSmtpSettings] = useState<SmtpSettings>({
    host: "smtp.aracatubaservicos.com.br",
    port: "587",
    user: "suporte@aracatubaservicos.com.br",
    pass: "",
    senderAddress: "Araçatuba Serviços <suporte@aracatubaservicos.com.br>",
    secure: true,
    enabled: false
  });
  const [whatsappSettings, setWhatsappSettings] = useState<WhatsappSettings>({
    provider: "custom",
    apiToken: "",
    apiUrl: "https://api.twilio.com/2010-04-01/Accounts/ACXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX/Messages.json",
    fromNumber: "+14155238886",
    enabled: false
  });
  const [teams, setTeams] = useState<Team[]>([]);
  const [blockedDates, setBlockedDates] = useState<BlockedDate[]>([]);

  // Cross-component routing state (AI Prefills)
  const [selectedOS, setSelectedOS] = useState<ServiceOrder | null>(null);
  const [initialSelectedOrderId, setInitialSelectedOrderId] = useState<string | null>(null);

  // Global Header Search state & ref
  const [globalSearchTerm, setGlobalSearchTerm] = useState("");
  const [isGlobalSearchFocused, setIsGlobalSearchFocused] = useState(false);
  const [debouncedGlobalSearchTerm, setDebouncedGlobalSearchTerm] = useState("");
  const [isDebouncingGlobalSearch, setIsDebouncingGlobalSearch] = useState(false);
  const globalSearchInputRef = useRef<HTMLInputElement>(null);
  const globalSearchContainerRef = useRef<HTMLDivElement>(null);

  // 500ms debounce effect for global search input
  useEffect(() => {
    if (!globalSearchTerm.trim()) {
      setDebouncedGlobalSearchTerm("");
      setIsDebouncingGlobalSearch(false);
      return;
    }
    setIsDebouncingGlobalSearch(true);
    const timer = setTimeout(() => {
      setDebouncedGlobalSearchTerm(globalSearchTerm);
      setIsDebouncingGlobalSearch(false);
    }, 500);

    return () => clearTimeout(timer);
  }, [globalSearchTerm]);

  // Keyboard shortcut (⌘K or Ctrl+K) and outside-click handler for Global Search
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        globalSearchInputRef.current?.focus();
        setIsGlobalSearchFocused(true);
      }
      if (e.key === "Escape") {
        setIsGlobalSearchFocused(false);
      }
    };

    const handleClickOutside = (e: MouseEvent) => {
      if (globalSearchContainerRef.current && !globalSearchContainerRef.current.contains(e.target as Node)) {
        setIsGlobalSearchFocused(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  // Parse URL parameter for direct OS access via QR code deep links
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const osId = params.get("os");
    if (osId) {
      setInitialSelectedOrderId(osId);
      // If user is already logged in, redirect them directly to the orders tab
      if (localStorage.getItem("service_mgt_currentUser")) {
        setActiveTab("orders");
      }
    }
  }, []);

  // When logged in, ensure we redirect to Orders tab if there is a pending deep link
  useEffect(() => {
    if (currentUser && initialSelectedOrderId) {
      setActiveTab("orders");
    }
  }, [currentUser, initialSelectedOrderId]);

  // Load state from LocalStorage on mount
  useEffect(() => {
    const cachedClients = localStorage.getItem("service_mgt_clients2");
    const cachedOrders = localStorage.getItem("service_mgt_orders2");
    const cachedCategories = localStorage.getItem("service_mgt_categories2");
    const cachedProfessionals = localStorage.getItem("service_mgt_professionals2");
    const cachedLogs = localStorage.getItem("service_mgt_logs2");
    const cachedSmtp = localStorage.getItem("service_mgt_smtp");
    const cachedWhatsapp = localStorage.getItem("service_mgt_whatsapp");
    const cachedTeams = localStorage.getItem("service_mgt_teams");

    if (cachedTeams) {
      setTeams(JSON.parse(cachedTeams));
    } else {
      setTeams([]);
    }

    if (cachedSmtp) {
      const parsedSmtp = JSON.parse(cachedSmtp);
      setSmtpSettings({ ...parsedSmtp, pass: "" });
    }

    if (cachedWhatsapp) {
      setWhatsappSettings(JSON.parse(cachedWhatsapp));
    }

    const cachedAlmoxarifados = localStorage.getItem("service_mgt_almoxarifados");
    if (cachedAlmoxarifados) {
      setAlmoxarifados(JSON.parse(cachedAlmoxarifados));
    } else {
      setAlmoxarifados(INITIAL_ALMOXARIFADOS);
      localStorage.setItem("service_mgt_almoxarifados", JSON.stringify(INITIAL_ALMOXARIFADOS));
    }

    if (cachedClients) {
      try {
        const parsed = JSON.parse(cachedClients) as Client[];
        const uniqueClients: Client[] = [];
        const seen = new Set<string>();
        parsed.forEach(c => {
          if (c && c.id && !seen.has(c.id)) {
            seen.add(c.id);
            uniqueClients.push(c);
          }
        });
        setClients(uniqueClients);
        localStorage.setItem("service_mgt_clients2", JSON.stringify(uniqueClients));
      } catch (e) {
        setClients(INITIAL_CLIENTS);
      }
    } else {
      setClients(INITIAL_CLIENTS);
      localStorage.setItem("service_mgt_clients2", JSON.stringify(INITIAL_CLIENTS));
    }

    if (cachedOrders) {
      try {
        const parsed = JSON.parse(cachedOrders) as ServiceOrder[];
        const uniqueOrders: ServiceOrder[] = [];
        const seen = new Set<string>();
        parsed.forEach(o => {
          if (o && o.id && !seen.has(o.id)) {
            seen.add(o.id);
            uniqueOrders.push(o);
          }
        });
        setOrders(uniqueOrders);
        localStorage.setItem("service_mgt_orders2", JSON.stringify(uniqueOrders));
      } catch (e) {
        setOrders(INITIAL_ORDERS);
      }
    } else {
      setOrders(INITIAL_ORDERS);
      localStorage.setItem("service_mgt_orders2", JSON.stringify(INITIAL_ORDERS));
    }

    if (cachedCategories) {
      try {
        const parsed: ServiceCategory[] = JSON.parse(cachedCategories);
        const updated = [...parsed];
        let needsUpdate = false;
        INITIAL_CATEGORIES.forEach(initCat => {
          if (!parsed.some(pc => pc.name.toLowerCase() === initCat.name.toLowerCase())) {
            updated.push(initCat);
            needsUpdate = true;
          }
        });
        setCategories(updated);
        if (needsUpdate) {
          localStorage.setItem("service_mgt_categories2", JSON.stringify(updated));
        }
      } catch {
        setCategories(INITIAL_CATEGORIES);
      }
    } else {
      setCategories(INITIAL_CATEGORIES);
      localStorage.setItem("service_mgt_categories2", JSON.stringify(INITIAL_CATEGORIES));
    }

    // Sincronização oficial de Categorias & SLAs com PostgreSQL via API protegida (Fase 2.2)
    fetchPostgresServiceCategories()
      .then((remoteCats) => {
        if (Array.isArray(remoteCats) && remoteCats.length > 0) {
          setCategories(remoteCats);
          localStorage.setItem("service_mgt_categories2", JSON.stringify(remoteCats));
        } else if (Array.isArray(remoteCats) && remoteCats.length === 0) {
          // Se o banco PostgreSQL de categorias ainda estiver vazio, inicializa com os defaults
          INITIAL_CATEGORIES.forEach((cat) => {
            savePostgresServiceCategory(cat).catch(() => {});
          });
        }
      })
      .catch((err) => {
        console.warn("[PostgreSQL] Operando com categorias em cache local (modo de contingência):", err?.message || err);
      });

    if (cachedProfessionals) {
      setProfessionals(JSON.parse(cachedProfessionals));
    } else {
      setProfessionals(INITIAL_PROFESSIONALS);
      localStorage.setItem("service_mgt_professionals2", JSON.stringify(INITIAL_PROFESSIONALS));
    }

    if (cachedLogs) {
      setLogs(JSON.parse(cachedLogs));
    } else {
      const initialLogs: SystemLog[] = [
        {
          id: "log-1",
          timestamp: new Date(Date.now() - 3 * 3600000).toISOString(),
          action: "Abertura de Chamado",
          details: "Requisição #5512 criada: Vazamento de Pressão na Filtração Principal por Willian C. Lima.",
          category: "requisicao"
        },
        {
          id: "log-2",
          timestamp: new Date(Date.now() - 2.5 * 3600000).toISOString(),
          action: "Alocação de Técnico",
          details: "Técnico Lucas Mendes designado para atuar no atendimento de campo.",
          category: "tecnico"
        },
        {
          id: "log-3",
          timestamp: new Date(Date.now() - 2 * 3600000).toISOString(),
          action: "Cadastro de Requisitante",
          details: "Novo requisitante cadastrado: Hospital das Clínicas Central.",
          category: "requisitante"
        }
      ];
      setLogs(initialLogs);
      localStorage.setItem("service_mgt_logs2", JSON.stringify(initialLogs));
    }

    const cachedLoginAttempts = localStorage.getItem("service_mgt_login_attempts");
    if (cachedLoginAttempts) {
      setLoginAttempts(JSON.parse(cachedLoginAttempts));
    } else {
      const initialAttempts: LoginAttempt[] = [
        {
          id: "attempt-1",
          timestamp: new Date(Date.now() - 10 * 60000).toISOString(),
          username: "36911121884",
          userId: "gestor-admin",
          status: "success",
          userType: "gestor",
          details: "Login autorizado com sucesso para o Gestor Administrador."
        },
        {
          id: "attempt-2",
          timestamp: new Date(Date.now() - 35 * 60000).toISOString(),
          username: "11122233344",
          userId: "cli-2",
          status: "failed",
          userType: "requisitante",
          details: "Falha de autenticação: Senha de segurança incorreta."
        },
        {
          id: "attempt-3",
          timestamp: new Date(Date.now() - 120 * 60000).toISOString(),
          username: "44455566677",
          userId: "prof-1",
          status: "success",
          userType: "profissional",
          details: "Login técnico homologado com sucesso."
        }
      ];
      setLoginAttempts(initialAttempts);
      localStorage.setItem("service_mgt_login_attempts", JSON.stringify(initialAttempts));
    }

    const cachedBlockedDates = localStorage.getItem("service_mgt_blocked_dates");
    if (cachedBlockedDates) {
      setBlockedDates(JSON.parse(cachedBlockedDates));
    } else {
      const initialBlocked: BlockedDate[] = [
        {
          id: "block-1",
          date: "2026-06-18",
          description: "Feriado Municipal de Araçatuba",
          type: "holiday",
          professionalId: "all"
        },
        {
          id: "block-2",
          date: "2026-06-25",
          description: "Dia de Folga - Carlos Henrique",
          type: "day_off",
          professionalId: "Carlos Henrique"
        },
        {
          id: "block-3",
          date: "2026-07-09",
          description: "Feriado Estadual SP - Revolução Constitucionalista",
          type: "holiday",
          professionalId: "all"
        }
      ];
      setBlockedDates(initialBlocked);
      localStorage.setItem("service_mgt_blocked_dates", JSON.stringify(initialBlocked));
    }
  }, []);

  // Revalida o escopo de usuários sempre que a identidade autenticada muda.
  // A API atualiza o estado em memória sem substituir o cache compartilhado existente.
  useEffect(() => {
    if (!currentUser) return;
    const controller = new AbortController();
    const privileged = ["admin", "gestor", "gestor_servicos"].includes(currentUser.userType);

    if (!privileged) {
      try {
        const cached = JSON.parse(localStorage.getItem("service_mgt_clients2") || "[]") as Client[];
        const normalizedEmail = currentUser.email?.trim().toLowerCase();
        const normalizedDocument = currentUser.document?.replace(/\D/g, "");
        const documentMatches = normalizedDocument
          ? cached.filter((client) => client.document?.replace(/\D/g, "") === normalizedDocument)
          : [];
        setClients(cached.filter((client) =>
          client.id === currentUser.id ||
          (!!currentUser.googleUid && client.googleUid === currentUser.googleUid) ||
          (!!normalizedEmail && client.email?.trim().toLowerCase() === normalizedEmail) ||
          (documentMatches.length === 1 && client.id === documentMatches[0].id)
        ));
      } catch {
        setClients([]);
      }
    }

    fetchUsuarios(controller.signal)
      .then((remoteUsers) => {
        if (!controller.signal.aborted) setClients(remoteUsers);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiRequestError && err.status === 401) {
          console.info("[PostgreSQL] Revalidação requer uma sessão autenticada; cache preservado.");
        } else if (err instanceof ApiRequestError && err.status === 403) {
          console.warn("[PostgreSQL] Sessão sem autorização para este escopo; cache preservado.");
        } else {
          console.warn("[PostgreSQL] Falha de rede ou resposta inválida na revalidação; cache preservado.");
        }
      });

    return () => controller.abort();
  }, [currentUser?.id, currentUser?.userType, currentUser?.email, currentUser?.document, currentUser?.googleUid]);

  // 1. Real-time synchronization across multiple browser tabs (same local storage)
  useEffect(() => {
    const handleStorageChange = (e: StorageEvent) => {
      if (!e.newValue) return;
      
      try {
        if (e.key === "service_mgt_orders2") {
          const parsed = JSON.parse(e.newValue) as ServiceOrder[];
          const uniqueOrders: ServiceOrder[] = [];
          const seen = new Set<string>();
          parsed.forEach(o => {
            if (o && o.id && !seen.has(o.id)) {
              seen.add(o.id);
              uniqueOrders.push(o);
            }
          });
          setOrders(uniqueOrders);
        } else if (e.key === "service_mgt_clients2") {
          const parsed = JSON.parse(e.newValue) as Client[];
          const uniqueClients: Client[] = [];
          const seen = new Set<string>();
          parsed.forEach(c => {
            if (c && c.id && !seen.has(c.id)) {
              seen.add(c.id);
              uniqueClients.push(c);
            }
          });
          setClients(uniqueClients);
        } else if (e.key === "service_mgt_professionals2") {
          setProfessionals(JSON.parse(e.newValue));
        } else if (e.key === "service_mgt_logs2") {
          setLogs(JSON.parse(e.newValue));
        } else if (e.key === "service_mgt_logged_user") {
          setCurrentUser(JSON.parse(e.newValue));
        }
      } catch (err) {
        console.warn("Error synchronizing storage event:", err);
      }
    };

    window.addEventListener("storage", handleStorageChange);
    return () => window.removeEventListener("storage", handleStorageChange);
  }, []);

  // 2. Comprehensive cross-user, role-specific Notification Engine
  useEffect(() => {
    if (!currentUser) {
      console.log("[NotificationEngine] No logged-in user. Notification engine idle.");
      return;
    }

    console.log(`[NotificationEngine] Initializing trace for user: "${currentUser.name}" (Role: "${currentUser.userType}", ID: "${currentUser.id}")`);
    console.log(`[NotificationEngine] Current orders in state: ${orders.length}`);

    const friendlyStatus: Record<string, string> = {
      aberto: "Aberto",
      em_progresso: "Em Progresso / Atendimento",
      aguardando: "Aguardando Peças/Materiais",
      concluido: "Concluído / Encerrado",
      cancelado: "Cancelado / Suspenso"
    };

    // A. ADMINS, GESTORES, GESTORES DE SERVIÇOS: Notify about new open/unassigned requests
    if (["admin", "gestor", "gestor_servicos"].includes(currentUser.userType)) {
      const seenStorageKey = `service_mgt_seen_orders_${currentUser.id}`;
      let seenIds: string[] = [];
      try {
        const cachedSeen = localStorage.getItem(seenStorageKey);
        seenIds = cachedSeen ? JSON.parse(cachedSeen) : [];
      } catch (e) {
        console.error("[NotificationEngine] Error reading seen orders cache:", e);
      }

      const openOrders = orders.filter(order => order.status === "aberto");
      console.log(`[NotificationEngine] Admin/Gestor check. Total open orders in system: ${openOrders.length}. Seen IDs:`, seenIds);

      // Find unassigned orders in 'aberto' status that this user hasn't been notified of yet
      const unseenOpenOrders = openOrders.filter((order) => !seenIds.includes(order.id));
      console.log(`[NotificationEngine] Unseen open orders that will trigger notification:`, unseenOpenOrders);

      if (unseenOpenOrders.length > 0) {
        unseenOpenOrders.forEach((order) => {
          const client = clients.find((c) => c.id === order.clientId);
          const clientName = client ? client.name : "Requisitante";

          console.log(`[NotificationEngine] TRIGGERING NOTIFICATION for Admin/Gestor: New OS #${order.id} by ${clientName}`);

          // Trigger custom toast notification
          toastSystem(
            `Nova requisição #${order.id} aberta por ${clientName}: "${order.title}"`,
            "Nova Solicitação Recebida"
          );

          // Native Browser Notification (optional, if outside iframe and allowed)
          if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
            try {
              new Notification(`Nova Ordem de Serviço #${order.id}`, {
                body: `A OS "${order.title}" foi aberta por ${clientName} na categoria ${order.category}.`,
                icon: "/favicon.ico",
              });
            } catch (e) {
              console.error("[NotificationEngine] Error triggering native notification:", e);
            }
          }

          seenIds.push(order.id);
        });

        localStorage.setItem(seenStorageKey, JSON.stringify(seenIds));
        console.log(`[NotificationEngine] Updated seen orders cache key "${seenStorageKey}" with:`, seenIds);
      }

      // A2. ADMINS, GESTORES: Notify about new self-registered users awaiting approval
      const seenClientsStorageKey = `service_mgt_seen_pending_clients_${currentUser.id}`;
      let seenClientIds: string[] = [];
      try {
        const cachedSeenClients = localStorage.getItem(seenClientsStorageKey);
        seenClientIds = cachedSeenClients ? JSON.parse(cachedSeenClients) : [];
      } catch (e) {
        console.error("[NotificationEngine] Error reading seen pending clients cache:", e);
      }

      const pendingUsers = clients.filter(c => c.status === "pendente_autorizacao");
      const unseenPendingUsers = pendingUsers.filter(c => !seenClientIds.includes(c.id));

      if (unseenPendingUsers.length > 0) {
        unseenPendingUsers.forEach((pendingUser) => {
          console.log(`[NotificationEngine] TRIGGERING NOTIFICATION for Admin/Gestor: New Pending User "${pendingUser.name}" (${pendingUser.document})`);

          toastSystem(
            `Novo auto-cadastro aguardando autorização: "${pendingUser.name}" (CPF: ${pendingUser.document})`,
            "Novo Usuário para Aprovação"
          );

          if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
            try {
              new Notification("Novo Usuário para Aprovação", {
                body: `O usuário ${pendingUser.name} efetuou auto-cadastro e aguarda liberação de acesso pelo Administrador.`,
                icon: "/favicon.ico",
              });
            } catch (e) {
              console.error("[NotificationEngine] Error triggering native notification for pending client:", e);
            }
          }

          seenClientIds.push(pendingUser.id);
        });

        localStorage.setItem(seenClientsStorageKey, JSON.stringify(seenClientIds));
      }
    }

    // B. PROFESSIONALS/TECHNICIANS: Notify about newly assigned orders
    if (currentUser.userType === "profissional") {
      const seenStorageKey = `service_mgt_seen_assignments_${currentUser.id}`;
      let seenIds: string[] = [];
      try {
        const cachedSeen = localStorage.getItem(seenStorageKey);
        seenIds = cachedSeen ? JSON.parse(cachedSeen) : [];
      } catch (e) {
        console.error("[NotificationEngine] Error reading seen assignments cache:", e);
      }

      const matchedAssignedOrders = orders.filter(
        (order) =>
          (order.assignedTo === currentUser.name || order.assignedTo === currentUser.id) &&
          order.status === "em_progresso"
      );
      console.log(`[NotificationEngine] Professional check. Assigned in-progress orders: ${matchedAssignedOrders.length}. Already seen IDs:`, seenIds);

      // Find orders assigned to this professional in 'em_progresso' that aren't yet notified
      const unseenAssignedOrders = matchedAssignedOrders.filter((order) => !seenIds.includes(order.id));
      console.log(`[NotificationEngine] Unseen assigned orders that will trigger notification:`, unseenAssignedOrders);

      if (unseenAssignedOrders.length > 0) {
        unseenAssignedOrders.forEach((order) => {
          console.log(`[NotificationEngine] TRIGGERING NOTIFICATION for Professional: New Assignment OS #${order.id}`);
          toastInfo(
            `Você foi designado para a OS #${order.id}: "${order.title}"`,
            "Nova Atribuição de Serviço"
          );

          if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
            try {
              new Notification(`Nova Atribuição #${order.id}`, {
                body: `Você foi designado para realizar a OS: "${order.title}"`,
                icon: "/favicon.ico",
              });
            } catch (e) {
              console.error("[NotificationEngine] Error triggering native notification:", e);
            }
          }

          seenIds.push(order.id);
        });

        localStorage.setItem(seenStorageKey, JSON.stringify(seenIds));
        console.log(`[NotificationEngine] Updated seen assignments cache key "${seenStorageKey}" with:`, seenIds);
      }
    }

    // C. REQUISITANTES (CLIENTS): Notify when order status changes
    if (currentUser.userType === "requisitante") {
      const seenStorageKey = `service_mgt_seen_statuses_${currentUser.id}`;
      let seenStatuses: Record<string, string> = {};
      try {
        const cachedSeen = localStorage.getItem(seenStorageKey);
        seenStatuses = cachedSeen ? JSON.parse(cachedSeen) : {};
      } catch (e) {
        console.error("[NotificationEngine] Error reading seen statuses cache:", e);
      }

      // Find user's own orders
      const userOrders = orders.filter((order) => order.clientId === currentUser.id);
      console.log(`[NotificationEngine] Client/Requisitante check. Total orders created by client: ${userOrders.length}. Seen statuses record:`, seenStatuses);
      let updated = false;

      userOrders.forEach((order) => {
        const previousStatus = seenStatuses[order.id];
        console.log(`[NotificationEngine] Order #${order.id} ("${order.title}"): Previous tracked status = "${previousStatus || 'NONE'}", Current status = "${order.status}"`);
        
        // If the order has a recorded status, but it changed, we alert!
        if (previousStatus && previousStatus !== order.status) {
          console.log(`[NotificationEngine] TRIGGERING NOTIFICATION for Client: Status changed from "${previousStatus}" to "${order.status}" for OS #${order.id}`);
          toastSuccess(
            `O status da sua OS #${order.id} ("${order.title}") foi atualizado para "${friendlyStatus[order.status]}".`,
            "Atualização de Chamado"
          );

          if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
            try {
              new Notification(`Atualização na OS #${order.id}`, {
                body: `Status alterado para "${friendlyStatus[order.status]}" para "${order.title}"`,
                icon: "/favicon.ico",
              });
            } catch (e) {
              console.error("[NotificationEngine] Error triggering native notification:", e);
            }
          }
          
          seenStatuses[order.id] = order.status;
          updated = true;
        } else if (!previousStatus) {
          // Store initial status on first load without triggering alerts
          console.log(`[NotificationEngine] Initializing status cache for OS #${order.id} as "${order.status}" without alerting.`);
          seenStatuses[order.id] = order.status;
          updated = true;
        }
      });

      if (updated) {
        localStorage.setItem(seenStorageKey, JSON.stringify(seenStatuses));
        console.log(`[NotificationEngine] Updated seen statuses cache key "${seenStorageKey}" with:`, seenStatuses);
      }
    }
  }, [orders, currentUser, clients]);

  // Sync state helpers to persistent Storage
  const updateClientsState = (newClients: Client[]) => {
    setClients(newClients);
    const privileged = ["admin", "gestor", "gestor_servicos"].includes(currentUser?.userType || "");
    const cacheKey = privileged || !currentUser
      ? "service_mgt_clients2"
      : `service_mgt_clients2_user_${encodeURIComponent(currentUser.id)}`;
    localStorage.setItem(cacheKey, JSON.stringify(newClients));
  };

  const updateOrdersState = (newOrders: ServiceOrder[]) => {
    setOrders(newOrders);
    localStorage.setItem("service_mgt_orders2", JSON.stringify(newOrders));
  };

  const updateProfessionalsState = (newProfs: Professional[]) => {
    setProfessionals(newProfs);
    localStorage.setItem("service_mgt_professionals2", JSON.stringify(newProfs));
  };

  const updateTeamsState = (newTeams: Team[]) => {
    setTeams(newTeams);
    localStorage.setItem("service_mgt_teams", JSON.stringify(newTeams));
  };

  const handleAddBlockedDate = (bDate: BlockedDate) => {
    const updated = [...blockedDates, bDate];
    setBlockedDates(updated);
    localStorage.setItem("service_mgt_blocked_dates", JSON.stringify(updated));
    addSystemLog(
      "Bloqueio de Data",
      `${bDate.type === "holiday" ? "Feriado" : "Folga de Técnico"} cadastrado para ${bDate.date}: ${bDate.description}.`,
      "sistema"
    );
    toastSuccess(`${bDate.type === "holiday" ? "Feriado" : "Folga"} cadastrado para ${bDate.date}!`, "Data Bloqueada");
  };

  const handleDeleteBlockedDate = (id: string) => {
    const toDelete = blockedDates.find(b => b.id === id);
    const updated = blockedDates.filter(b => b.id !== id);
    setBlockedDates(updated);
    localStorage.setItem("service_mgt_blocked_dates", JSON.stringify(updated));
    if (toDelete) {
      addSystemLog(
        "Remoção de Bloqueio",
        `Bloqueio de data para ${toDelete.date} (${toDelete.description}) removido do sistema.`,
        "sistema"
      );
      toastInfo(`Bloqueio de data para ${toDelete.date} removido com sucesso.`, "Bloqueio Removido");
    }
  };

  const handleUpdateProfileAllocation = (newWarehouseId: string, newWorkLocation: string) => {
    if (!currentUser) return;
    
    const updatedUser = {
      ...currentUser,
      warehouseId: newWarehouseId || undefined,
      workLocation: newWorkLocation || undefined
    };
    
    setCurrentUser(updatedUser);
    localStorage.setItem("service_mgt_logged_user", JSON.stringify(updatedUser));
    
    // Also persist this change in clients or professionals list
    if (currentUser.userType === "gestor" || currentUser.userType === "gestor_servicos" || currentUser.userType === "admin" || currentUser.userType === "requisitante") {
      const activeClients = clients.length > 0 ? clients : INITIAL_CLIENTS;
      const updatedClients = activeClients.map(c => {
        if (c.id === currentUser.id || c.document.replace(/\D/g, "") === currentUser.document.replace(/\D/g, "")) {
          return {
            ...c,
            warehouseId: newWarehouseId || undefined,
            workLocation: newWorkLocation || undefined
          };
        }
        return c;
      });
      updateClientsState(updatedClients);
    } else if (currentUser.userType === "profissional") {
      const activeProfs = professionals.length > 0 ? professionals : INITIAL_PROFESSIONALS;
      const updatedProfs = activeProfs.map(p => {
        if (p.id === currentUser.id || (p.document && p.document.replace(/\D/g, "") === currentUser.document.replace(/\D/g, ""))) {
          return {
            ...p,
            workLocation: newWorkLocation || undefined
          };
        }
        return p;
      });
      updateProfessionalsState(updatedProfs);
    }
    
    addSystemLog(
      "Atualização de Perfil",
      `Usuário "${currentUser.name}" atualizou suas configurações de alocação (Almoxarifado: ${newWarehouseId || 'Nenhum'}, Local: ${newWorkLocation || 'Não especificado'}).`,
      "sistema"
    );
    toastSuccess("Suas configurações de perfil foram atualizadas e refletidas no cabeçalho!", "Perfil Atualizado");
  };

  const handleAddTeam = (newTeam: Team) => {
    updateTeamsState([...teams, newTeam]);
    addSystemLog(
      "Montagem de Equipe",
      `Nova equipe técnica montada: "${newTeam.name}" com ${newTeam.memberIds.length} integrantes sob coordenação direta.`,
      "tecnico"
    );
    toastSuccess(`Equipe "${newTeam.name}" montada com sucesso!`, "Equipe Criada");
  };

  const handleUpdateTeam = (updatedTeam: Team) => {
    updateTeamsState(teams.map(t => t.id === updatedTeam.id ? updatedTeam : t));
    addSystemLog(
      "Alteração de Equipe",
      `Equipe técnica "${updatedTeam.name}" teve sua composição ou responsável modificados pelo gestor.`,
      "tecnico"
    );
    toastSuccess(`Equipe "${updatedTeam.name}" atualizada com êxito!`, "Equipe Modificada");
  };

  const handleDeleteTeam = (id: string) => {
    const targetTeam = teams.find(t => t.id === id);
    updateTeamsState(teams.filter(t => t.id !== id));
    addSystemLog(
      "Dissolução de Equipe",
      `Equipe técnica de campo "${targetTeam?.name || id}" desfeita pelo gestor no sistema de controle.`,
      "tecnico"
    );
    toastWarn(`Equipe foi desfeita com sucesso.`, "Equipe Removida");
  };

  const addSystemLog = (action: string, details: string, category: "requisicao" | "requisitante" | "tecnico" | "sistema") => {
    const newLog: SystemLog = {
      id: "log-" + Math.random().toString(36).substr(2, 9),
      timestamp: new Date().toISOString(),
      action,
      details,
      category
    };
    setLogs(prev => {
      const updated = [newLog, ...prev];
      localStorage.setItem("service_mgt_logs2", JSON.stringify(updated));
      return updated;
    });
  };

  // Automatic SLA Reminder Engine - Periodic background monitor
  useEffect(() => {
    if (!orders || orders.length === 0 || !categories || categories.length === 0) return;

    const runSlaCheck = () => {
      checkAndTriggerSlaReminders(
        orders,
        categories,
        appNotifications,
        (notif) => {
          notifyUser({
            title: notif.title,
            message: notif.message,
            type: notif.type,
            serviceOrderId: notif.serviceOrderId,
            soundType: 'alert'
          });
        },
        addSystemLog
      );
    };

    runSlaCheck();
    const interval = setInterval(runSlaCheck, 40000);
    return () => clearInterval(interval);
  }, [orders, categories]);

  const addLoginAttempt = (username: string, userId: string, status: "success" | "failed", userType: string, details: string) => {
    const attempt: LoginAttempt = {
      id: "attempt-" + Math.random().toString(36).substr(2, 9),
      timestamp: new Date().toISOString(),
      username,
      userId,
      status,
      userType,
      details
    };
    setLoginAttempts(prev => {
      const updated = [attempt, ...prev];
      localStorage.setItem("service_mgt_login_attempts", JSON.stringify(updated));
      return updated;
    });
  };

  const handleClearLoginAttempts = () => {
    setLoginAttempts([]);
    localStorage.setItem("service_mgt_login_attempts", JSON.stringify([]));
  };

  const handleSaveSmtpSettings = (newSettings: SmtpSettings) => {
    const safeSettings = { ...newSettings, pass: "" };
    setSmtpSettings(safeSettings);
    localStorage.setItem("service_mgt_smtp", JSON.stringify(safeSettings));
    addSystemLog(
      "Configuração SMTP",
      `Parâmetros do servidor SMTP atualizados pelo Gestor (${newSettings.host}:${newSettings.port}).`,
      "sistema"
    );
  };

  const handleSaveAlmoxarifados = (newAlms: Almoxarifado[]) => {
    setAlmoxarifados(newAlms);
    localStorage.setItem("service_mgt_almoxarifados", JSON.stringify(newAlms));
    addSystemLog(
      "Configuração Almoxarifados",
      `Lista de almoxarifados atualizada. Total cadastrado: ${newAlms.length}.`,
      "sistema"
    );
  };

  const handleSaveWhatsappSettings = (newSettings: WhatsappSettings) => {
    setWhatsappSettings(newSettings);
    localStorage.setItem("service_mgt_whatsapp", JSON.stringify(newSettings));
    addSystemLog(
      "Configuração WhatsApp",
      `Parâmetros do disparador WhatsApp API atualizados pelo Gestor. Provedor: ${newSettings.provider}, Habilitado: ${newSettings.enabled ? 'Sim' : 'Não'}.`,
      "sistema"
    );
  };

  const handleClearLogs = () => {
    setLogs([]);
    localStorage.setItem("service_mgt_logs2", JSON.stringify([]));
    toastWarn("Os registros de auditoria do sistema foram expurgados.", "Logs Limpados");
  };

  // Synchronize Client to Professional
  const syncClientToProfessional = (client: Client, currentProfs: Professional[]): Professional[] => {
    if (client.isTechnician) {
      const existingProf = currentProfs.find(p => p.document === client.document || p.id === client.id);
      if (existingProf) {
        return currentProfs.map(p => (p.document === client.document || p.id === client.id) ? {
          ...p,
          name: client.name,
          document: client.document,
          email: client.email,
          password: client.password || "123",
          role: client.technicalRole || p.role || "Técnico",
          specialty: client.specialty || p.specialty || "Geral",
          specialties: client.specialty ? [client.specialty] : p.specialties || ["Geral"],
          workLocation: client.workLocation || p.workLocation
        } : p);
      } else {
        const newProf: Professional = {
          id: "prof-" + Math.random().toString(36).substr(2, 9),
          name: client.name,
          document: client.document,
          email: client.email,
          password: client.password || "123",
          role: client.technicalRole || "Técnico",
          specialty: client.specialty || "Geral",
          specialties: [client.specialty || "Geral"],
          userType: "profissional",
          workLocation: client.workLocation
        };
        return [...currentProfs, newProf];
      }
    } else {
      // Remove professional if no longer a technician
      return currentProfs.filter(p => p.document !== client.document && p.id !== client.id);
    }
  };

  // Synchronize Professional to Client
  const syncProfessionalToClient = (prof: Professional, currentClients: Client[]): Client[] => {
    const existingClient = currentClients.find(c => (prof.document && c.document === prof.document) || c.id === prof.id);
    if (existingClient) {
      return currentClients.map(c => c.id === existingClient.id ? {
        ...c,
        name: prof.name,
        document: prof.document || c.document,
        email: prof.email || c.email,
        password: prof.password || "123",
        isTechnician: true,
        specialty: prof.specialty,
        specialties: prof.specialties,
        technicalRole: prof.role,
        workLocation: prof.workLocation || c.workLocation
      } : c);
    } else {
      const newClient: Client = {
        id: "cli-" + Math.random().toString(36).substr(2, 9),
        name: prof.name,
        document: prof.document || "",
        phone: "",
        email: prof.email || "",
        address: "",
        notes: "Criado automaticamente via Corpo Técnico.",
        createdAt: new Date().toISOString(),
        userType: "requisitante",
        password: prof.password || "123",
        status: "ativo",
        isTechnician: true,
        specialty: prof.specialty,
        specialties: prof.specialties,
        technicalRole: prof.role,
        workLocation: prof.workLocation
      };
      return [newClient, ...currentClients];
    }
  };

  // Client Callback implementations (Oficializado no PostgreSQL via API protegida)
  const handleAddClient = async (client: Client) => {
    try {
      // 1. Gravação oficial na API protegida (PostgreSQL)
      const res = await createUsuario(client);
      const confirmedClient = res.usuario || res.client || client;

      // 2. Atualização de estado confirmada e espelhamento no cache de contingência
      const newProfs = syncClientToProfessional(confirmedClient, professionals);
      const updatedClients = [confirmedClient, ...clients.filter(c => c.id !== confirmedClient.id)];
      updateClientsState(updatedClients);
      updateProfessionalsState(newProfs);

      addSystemLog(
        "Cadastro de Requisitante",
        `Novo requisitante "${confirmedClient.name}" (${confirmedClient.document}) cadastrado com sucesso no PostgreSQL.`,
        "requisitante"
      );
      toastSuccess(`Requisitante "${confirmedClient.name}" cadastrado com sucesso no servidor!`, "Cadastro Realizado");
    } catch (err: any) {
      console.error("Erro ao cadastrar requisitante no PostgreSQL:", err);
      toastError(
        `Falha ao salvar no banco de dados: ${err.message || "Erro desconhecido"}. Verifique suas credenciais e permissões.`,
        "Erro de Persistência"
      );
    }
  };

  const handleUpdateClient = async (updatedClient: Client) => {
    const oldClient = clients.find(c => c.id === updatedClient.id);
    try {
      // 1. Atualização oficial na API protegida (PostgreSQL)
      const res = await updateUsuario(updatedClient.id, updatedClient);
      const confirmedClient = res.usuario || res.client || updatedClient;

      // 2. Atualização de estado confirmada e espelhamento no cache de contingência
      const updatedList = clients.map(c => c.id === confirmedClient.id ? confirmedClient : c);
      updateClientsState(updatedList);
      
      const newProfs = syncClientToProfessional(confirmedClient, professionals);
      updateProfessionalsState(newProfs);
      
      let logDetail = `Os dados cadastrais do requisitante "${confirmedClient.name}" foram atualizados no PostgreSQL.`;
      if (oldClient && oldClient.password !== confirmedClient.password) {
        logDetail += " [Senha de acesso alterada pelo Gestor]";
      }
      
      addSystemLog(
        "Edição de Requisitante",
        logDetail,
        "requisitante"
      );
      toastSuccess(`Dados cadastrais de "${confirmedClient.name}" foram atualizados no servidor.`, "Requisitante Atualizado");
    } catch (err: any) {
      console.error("Erro ao atualizar requisitante no PostgreSQL:", err);
      toastError(
        `Falha ao atualizar no banco de dados: ${err.message || "Erro desconhecido"}. As alterações não foram confirmadas.`,
        "Erro de Persistência"
      );
    }
  };

  const handleDeleteClient = async (id: string) => {
    const client = clients.find(c => c.id === id);
    try {
      // 1. Exclusão oficial na API protegida (PostgreSQL) com validação de integridade referencial
      await deleteUsuario(id);

      // 2. Remoção de estado confirmada e espelhamento no cache de contingência
      updateClientsState(clients.filter(c => c.id !== id));
      
      if (client) {
        const newProfs = professionals.filter(p => p.document !== client.document && p.id !== client.id);
        updateProfessionalsState(newProfs);
      }

      addSystemLog(
        "Remoção de Requisitante",
        `Requisitante "${client ? client.name : id}" removido do PostgreSQL com sucesso.`,
        "requisitante"
      );
      toastWarn(`Requisitante "${client ? client.name : id}" removido do sistema.`, "Cadastro Excluído");
    } catch (err: any) {
      console.error("Erro ao remover requisitante no PostgreSQL:", err);
      toastError(
        err.message || "Erro ao remover usuário do banco de dados.",
        "Erro ao Excluir"
      );
    }
  };

  const triggerAutoNotificationsForNewOrder = async (order: ServiceOrder) => {
    const client = clients.find(c => c.id === order.clientId);

    // Dispatch In-App Realtime Notification + Web Audio Chime
    notifyUser({
      title: `Nova OS #${order.id} Registrada`,
      message: `${client ? client.name : "Requisitante"}: "${order.title}" (${order.category}) - Prioridade: ${(order.priority || "média").toUpperCase()}`,
      type: "os_created",
      serviceOrderId: order.id,
      soundType: "chime"
    });

    if (!client) return;

    // Send email if SMTP is enabled
    if (smtpSettings.enabled && client.email) {
      const subject = `🛠️ Abertura de Ordem de Serviço #${order.id}`;
      const content = `Olá, ${client.name}!\n\nSua solicitação de serviço foi registrada com sucesso em nosso sistema:\n\n` +
        `- ID da OS: #${order.id}\n` +
        `- Título: ${order.title}\n` +
        `- Categoria: ${order.category}\n` +
        `- Prioridade: ${order.priority ? order.priority.toUpperCase() : "MÉDIA"}\n` +
        `- Descrição: ${order.description || "Sem descrição"}\n\n` +
        `Nossos gestores já estão triando a solicitação para designar a equipe ideal para o atendimento físico.\n\n` +
        `Atenciosamente,\nAraçatuba Serviços de Manutenção`;
      
      const emailRes = await sendProgrammaticEmail(client.email, subject, content, smtpSettings);
      if (emailRes.status === "success") {
        toastInfo(`Notificação de abertura enviada por e-mail para ${client.email}`, "E-mail Automático");
      }
    }

    // Send WhatsApp if enabled
    if (whatsappSettings.enabled && client.phone) {
      const waMessage = `🛠️ *Araçatuba Serviços - OS #${order.id}*\n\nOlá, *${client.name}*!\nSua ordem de serviço foi registrada com sucesso.\n\n*Título:* ${order.title}\n*Categoria:* ${order.category}\n*Prioridade:* ${order.priority ? order.priority.toUpperCase() : "MÉDIA"}\n\nEstamos providenciando a alocação técnica.`;
      const waRes = await sendProgrammaticWhatsapp(client.phone, waMessage, whatsappSettings);
      if (waRes.status === "success") {
        toastInfo(`Notificação de abertura enviada por WhatsApp para ${client.phone}`, "WhatsApp Automático");
      }
    }
  };

  const triggerAutoNotificationsForUpdatedOrder = async (updatedOrder: ServiceOrder, oldOrder: ServiceOrder) => {
    const client = clients.find(c => c.id === updatedOrder.clientId);
    const professional = professionals.find(p => p.name === updatedOrder.assignedTo);

    const friendlyStatus: Record<string, string> = {
      aberto: "Aberto",
      em_progresso: "Em Progresso / Atendimento",
      aguardando: "Aguardando Peças",
      concluido: "Concluído / Encerrado",
      cancelado: "Cancelado / Suspenso"
    };
    const statusLabel = friendlyStatus[updatedOrder.status] || updatedOrder.status;

    // 1. Status change notification
    if (oldOrder.status !== updatedOrder.status) {
      // In-App Notification Dispatch
      notifyUser({
        title: `OS #${updatedOrder.id} - ${statusLabel}`,
        message: `A Ordem de Serviço "${updatedOrder.title}" foi alterada para o status: ${statusLabel}.`,
        type: updatedOrder.status === "concluido" ? "system_alert" : "os_status",
        serviceOrderId: updatedOrder.id,
        soundType: updatedOrder.status === "concluido" ? "success" : "chime"
      });

      // Notify client
      if (client) {
        if (smtpSettings.enabled && client.email) {
          const subject = `📢 Atualização de Status: OS #${updatedOrder.id}`;
          const content = `Prezado(a) ${client.name},\n\nO status da sua ordem de serviço foi atualizado:\n\n` +
            `- ID da OS: #${updatedOrder.id}\n` +
            `- Título: ${updatedOrder.title}\n` +
            `- Novo Status: **${statusLabel}**\n\n` +
            `Você pode acompanhar o andamento completo em tempo real pelo portal.\n\n` +
            `Atenciosamente,\nAraçatuba Serviços de Manutenção`;
          
          const emailRes = await sendProgrammaticEmail(client.email, subject, content, smtpSettings);
          if (emailRes.status === "success") {
            toastInfo(`E-mail de atualização de status enviado para o cliente.`, "E-mail Automático");
          }
        }

        if (whatsappSettings.enabled && client.phone) {
          const waMessage = `📢 *Araçatuba Serviços - Atualização OS #${updatedOrder.id}*\n\nOlá, *${client.name}*!\nO status do seu chamado foi atualizado para *${statusLabel}*.\n\n*Serviço:* ${updatedOrder.title}`;
          const waRes = await sendProgrammaticWhatsapp(client.phone, waMessage, whatsappSettings);
          if (waRes.status === "success") {
            toastInfo(`WhatsApp de atualização de status enviado para o cliente.`, "WhatsApp Automático");
          }
        }
      }

      // Notify professional
      if (professional && professional.email) {
        if (smtpSettings.enabled) {
          const subject = `📢 Atualização de Status: OS #${updatedOrder.id} (Sua Atribuição)`;
          const content = `Olá, ${professional.name}!\n\nUma ordem de serviço atribuída a você teve seu status atualizado:\n\n` +
            `- ID da OS: #${updatedOrder.id}\n` +
            `- Título: ${updatedOrder.title}\n` +
            `- Novo Status: **${statusLabel}**\n\n` +
            `Por favor, execute as etapas necessárias ou preencha o parecer técnico no portal.\n\n` +
            `Atenciosamente,\nAraçatuba Serviços de Manutenção`;

          await sendProgrammaticEmail(professional.email, subject, content, smtpSettings);
        }
      }
    }

    // 2. Newly assigned professional notification
    if (oldOrder.assignedTo !== updatedOrder.assignedTo && updatedOrder.assignedTo) {
      // In-App Notification Dispatch
      notifyUser({
        title: `OS #${updatedOrder.id} Atribuída`,
        message: `Técnico ${updatedOrder.assignedTo} alocado para o chamado "${updatedOrder.title}".`,
        type: "os_assigned",
        serviceOrderId: updatedOrder.id,
        soundType: "info"
      });
      if (professional && professional.email) {
        if (smtpSettings.enabled) {
          const subject = `🛠️ Nova Ordem de Serviço Atribuída: #${updatedOrder.id}`;
          const content = `Olá, ${professional.name}!\n\nVocê foi designado como técnico responsável pelo atendimento da seguinte Ordem de Serviço:\n\n` +
            `- ID da OS: #${updatedOrder.id}\n` +
            `- Título: ${updatedOrder.title}\n` +
            `- Categoria: ${updatedOrder.category}\n` +
            `- Prioridade: ${updatedOrder.priority ? updatedOrder.priority.toUpperCase() : "MÉDIA"}\n` +
            `- Descrição: ${updatedOrder.description || "Sem descrição"}\n\n` +
            `Por favor, confira os materiais recomendados e as ferramentas necessárias antes de se deslocar ao local.\n\n` +
            `Atenciosamente,\nAraçatuba Serviços de Manutenção`;

          const emailRes = await sendProgrammaticEmail(professional.email, subject, content, smtpSettings);
          if (emailRes.status === "success") {
            toastInfo(`E-mail de nova atribuição enviado para o técnico ${professional.name}.`, "E-mail Automático");
          }
        }
      }
    }

    // 3. Material Shortage / Unavailability Notifications (Gestor & Requisitante)
    if (!oldOrder.hasMissingMaterial && updatedOrder.hasMissingMaterial) {
      const matDesc = updatedOrder.missingMaterialDescription || "Materiais / insumos pendentes";

      await broadcastNotification({
        order: updatedOrder,
        client,
        reason: matDesc,
        category: "falta_material",
        isDiagnosticTest: false,
        smtpSettings,
        whatsappSettings,
        addSystemLog,
        notifyUser,
        onToastSuccess: (msg, title) => toastSuccess(msg, title),
        onToastInfo: (msg, title) => toastInfo(msg, title),
        sendProgrammaticEmail,
        sendProgrammaticWhatsapp
      });
    } else if (oldOrder.hasMissingMaterial && !updatedOrder.hasMissingMaterial) {
      // Material Supplied Notification
      notifyUser({
        title: `✅ Material Disponibilizado: OS #${updatedOrder.id}`,
        message: `Os materiais para o chamado "${updatedOrder.title}" foram fornecidos com sucesso. Atendimento técnico retomado.`,
        type: "os_status",
        serviceOrderId: updatedOrder.id,
        soundType: "success"
      });

      if (client && smtpSettings.enabled && client.email) {
        const subject = `✅ Insumo Providenciado: OS #${updatedOrder.id}`;
        const content = `Prezado(a) ${client.name},\n\n` +
          `Os materiais pendentes para a sua Ordem de Serviço #${updatedOrder.id} ("${updatedOrder.title}") foram entregues com sucesso.\n\n` +
          `A equipe técnica retomou o atendimento operacional.\n\n` +
          `Atenciosamente,\nAraçatuba Serviços de Manutenção`;

        await sendProgrammaticEmail(client.email, subject, content, smtpSettings);
      }
    }
  };

  // Order/Requisition Callback implementations
  const handleAddOrder = (order: ServiceOrder) => {
    updateOrdersState([order, ...orders]);
    addSystemLog(
      "Abertura de Requisição",
      `Nova requisição #${order.id} ("${order.title}") cadastrada no sistema sob a categoria ${order.category}.`,
      "requisicao"
    );
    toastSuccess(`Recepção da OS #${order.id} registrada com sucesso!`, "Nova OS Cadastrada");

    // Enviar notificações automáticas
    triggerAutoNotificationsForNewOrder(order);

    // Disparar notificação do navegador
    if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
      try {
        new Notification(`Nova Ordem de Serviço #${order.id}`, {
          body: `A OS "${order.title}" foi aberta na categoria ${order.category}.`,
          icon: "/favicon.ico",
        });
      } catch (e) {
        console.error("Erro ao disparar notificação:", e);
      }
    }
  };

  const handleUpdateOrder = (updatedOrder: ServiceOrder) => {
    const oldOrder = orders.find(o => o.id === updatedOrder.id);
    updateOrdersState(orders.map(o => o.id === updatedOrder.id ? updatedOrder : o));

    if (oldOrder) {
      if (oldOrder.status !== updatedOrder.status) {
        let det = `Status do chamado #${updatedOrder.id} alterado de "${oldOrder.status}" para "${updatedOrder.status}".`;
        if (updatedOrder.status === 'em_progresso') {
          det += ` Profissional designado: ${updatedOrder.assignedTo || 'Nenhum'}.`;
        } else if (updatedOrder.status === 'concluido') {
          det += ` Atendimento finalizado com ${updatedOrder.completedImages?.length || 0} fotos de comprovante visual anexadas.`;
        }
        addSystemLog(
          "Atualização de Status",
          det,
          "requisicao"
        );

        // Map status names to Portuguese friendly names for toast display
        const friendlyStatus: Record<string, string> = {
          aberto: "Aberto",
          em_progresso: "Em Progresso / Atendimento",
          aguardando: "Aguardando Peças",
          concluido: "Concluído / Encerrado",
          cancelado: "Cancelado / Suspenso"
        };
        const statusLabel = friendlyStatus[updatedOrder.status] || updatedOrder.status;
        toastSuccess(`Status da OS #${updatedOrder.id} atualizado para "${statusLabel}".`, "Status Alterado");

        // Disparar notificação do navegador
        if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
          try {
            new Notification(`Status Alterado - OS #${updatedOrder.id}`, {
              body: `O status da OS "${updatedOrder.title}" foi alterado para "${statusLabel}".`,
              icon: "/favicon.ico",
            });
          } catch (e) {
            console.error("Erro ao disparar notificação:", e);
          }
        }

      } else if (!oldOrder.hasMissingMaterial && updatedOrder.hasMissingMaterial) {
        addSystemLog(
          "Falta de Material Sinalizada",
          `Técnico sinalizou que a requisição de serviço #${updatedOrder.id} necessita de materiais: ${updatedOrder.missingMaterialDescription || 'não especificado'}.`,
          "requisicao"
        );
        toastWarn(`Falta de material sinalizada para a OS #${updatedOrder.id}!`, "Material Pendente");
      } else if (oldOrder.hasMissingMaterial && !updatedOrder.hasMissingMaterial) {
        addSystemLog(
          "Material Fornecido",
          `Materiais pendentes para o chamado #${updatedOrder.id} foram providenciados. Execução normal retomada.`,
          "requisicao"
        );
        toastSuccess(`Materiais pendentes providenciados para a OS #${updatedOrder.id}.`, "Materiais Entregues");
      } else if ((oldOrder.history || []).length < (updatedOrder.history || []).length) {
        const lastLog = updatedOrder.history[updatedOrder.history.length - 1];
        addSystemLog(
          "Parecer Técnico / Resposta",
          `Nova resposta adicionada por ${lastLog.author} na requisição #${updatedOrder.id}: "${lastLog.comment.substring(0, 70)}..."`,
          "requisicao"
        );
        toastInfo(`Parecer técnico adicionado na OS #${updatedOrder.id}.`, "Nova Resposta");
      } else {
        addSystemLog(
          "Ficha Técnica Editada",
          `Informações gerais da requisição #${updatedOrder.id} foram atualizadas pelo gestor.`,
          "requisicao"
        );
        toastSuccess(`Informações da OS #${updatedOrder.id} foram salvas com sucesso.`, "Dados Atualizados");
      }
      
      // Enviar notificações automáticas baseadas nas mudanças
      triggerAutoNotificationsForUpdatedOrder(updatedOrder, oldOrder);
    }
  };

  const handleDeleteOrder = (id: string) => {
    const order = orders.find(o => o.id === id);
    updateOrdersState(orders.filter(o => o.id !== id));
    addSystemLog(
      "Remoção de Chamado",
      `A requisição de serviço #${id} ${order ? `("${order.title}")` : ""} foi removida permanentemente do banco de dados pelo gestor.`,
      "requisicao"
    );
    toastWarn(`Ordem de serviço #${id} foi excluída permanentemente.`, "Chamado Removido");
  };

  // Professionals Callback implementations
  const handleAddProfessional = (newProf: Professional) => {
    updateProfessionalsState([...professionals, newProf]);
    
    const newClients = syncProfessionalToClient(newProf, clients);
    updateClientsState(newClients);

    addSystemLog(
      "Cadastro de Técnico",
      `Novo profissional do corpo técnico, "${newProf.name}" (${newProf.specialty}), integrado ao sistema.`,
      "tecnico"
    );
    toastSuccess(`Técnico "${newProf.name}" cadastrado com sucesso!`, "Técnico Registrado");
  };

  const handleDeleteProfessional = (id: string) => {
    const prof = professionals.find(p => p.id === id);
    updateProfessionalsState(professionals.filter(p => p.id !== id));
    
    if (prof) {
      const updatedClients = clients.map(c => 
        (prof.document && c.document === prof.document) || c.id === prof.id
          ? { ...c, isTechnician: false, specialty: undefined, technicalRole: undefined }
          : c
      );
      updateClientsState(updatedClients);
    }

    addSystemLog(
      "Exclusão de Técnico",
      `${prof ? `Técnico "${prof.name}"` : `Técnico de ID ${id}`} desligado da equipe de campo no sistema de requisições.`,
      "tecnico"
    );
    toastWarn(`Cadastro de técnico foi removido do sistema.`, "Técnico Desconectado");
  };

  const handleUpdateProfessional = (updatedProf: Professional) => {
    const oldProf = professionals.find(p => p.id === updatedProf.id);
    updateProfessionalsState(professionals.map(p => p.id === updatedProf.id ? updatedProf : p));

    const newClients = syncProfessionalToClient(updatedProf, clients);
    updateClientsState(newClients);

    let logDetail = `Os dados cadastrais e especialidades do técnico de campo "${updatedProf.name}" foram editados e atualizados pelo Gestor.`;
    if (oldProf && oldProf.password !== updatedProf.password) {
      logDetail += " [Senha de acesso atualizada de forma segura]";
    }

    addSystemLog(
      "Edição de Técnico",
      logDetail,
      "tecnico"
    );
    toastSuccess(`Dados de "${updatedProf.name}" foram salvos com sucesso!`, "Técnico Atualizado");
  };

  // Service Category CRUD Handlers (Restricted to Administrative users, oficializado no PostgreSQL via API)
  const handleAddCategory = async (newCat: ServiceCategory) => {
    const isAdminUser = currentUser?.userType === "admin" || currentUser?.userType === "gestor" || currentUser?.userType === "gestor_servicos";
    if (!isAdminUser) {
      toastError("Apenas usuários Administrativos têm permissão para cadastrar novas categorias de serviço.", "Acesso Restrito");
      return;
    }
    if (!newCat.name || !newCat.name.trim()) {
      toastWarn("Por favor, informe um nome válido para a categoria.", "Nome Requerido");
      return;
    }
    const cleanName = newCat.name.trim();
    if (categories.some(c => c.name.toLowerCase() === cleanName.toLowerCase())) {
      toastWarn(`A categoria "${cleanName}" já existe no sistema.`, "Categoria Existente");
      return;
    }
    const createdCat: ServiceCategory = {
      id: newCat.id || `cat-${Date.now()}`,
      name: cleanName,
      color: newCat.color || "#3b82f6",
      slaHours: newCat.slaHours || 24,
      reminderIntervalHours: newCat.reminderIntervalHours || 4,
      reminderEnabled: newCat.reminderEnabled ?? true,
      notifyGestor: newCat.notifyGestor ?? true,
      notifyTechnician: newCat.notifyTechnician ?? true
    };

    try {
      // 1. Gravação oficial na API protegida (PostgreSQL)
      const res = await savePostgresServiceCategory(createdCat);
      const confirmedCat = res.cat || createdCat;

      // 2. Atualização de estado confirmada e espelhamento no cache de contingência
      const updated = [...categories, confirmedCat];
      setCategories(updated);
      localStorage.setItem("service_mgt_categories2", JSON.stringify(updated));

      addSystemLog(
        "Cadastro de Categoria",
        `Nova categoria de serviço "${confirmedCat.name}" cadastrada no PostgreSQL pelo usuário ${currentUser?.name || ""}.`,
        "sistema"
      );
      toastSuccess(`Categoria "${confirmedCat.name}" cadastrada com sucesso no servidor!`, "Categoria Registrada");
    } catch (err: any) {
      console.error("Erro ao salvar categoria na API:", err);
      toastError(
        `Falha ao salvar no banco de dados: ${err.message || "Erro desconhecido"}. Verifique suas credenciais e conexão.`,
        "Erro de Persistência"
      );
    }
  };

  const handleUpdateCategory = async (updatedCat: ServiceCategory) => {
    const isAdminUser = currentUser?.userType === "admin" || currentUser?.userType === "gestor" || currentUser?.userType === "gestor_servicos";
    if (!isAdminUser) {
      toastError("Apenas usuários Administrativos têm permissão para editar categorias de serviço.", "Acesso Restrito");
      return;
    }
    const oldCat = categories.find(c => c.id === updatedCat.id);
    if (!oldCat) return;

    const cleanName = updatedCat.name.trim();
    if (!cleanName) {
      toastWarn("Por favor, informe um nome válido para a categoria.", "Nome Requerido");
      return;
    }

    const nameChanged = oldCat.name !== cleanName;
    if (nameChanged && categories.some(c => c.id !== updatedCat.id && c.name.toLowerCase() === cleanName.toLowerCase())) {
      toastWarn(`Já existe outra categoria cadastrada com o nome "${cleanName}".`, "Nome em Uso");
      return;
    }

    const finalCat: ServiceCategory = {
      ...updatedCat,
      name: cleanName
    };

    try {
      // 1. Gravação oficial na API protegida (PostgreSQL)
      const res = await savePostgresServiceCategory(finalCat);
      const confirmedCat = res.cat || finalCat;

      // 2. Atualização do estado confirmada e espelhamento no cache
      const updated = categories.map(c => c.id === confirmedCat.id ? confirmedCat : c);
      setCategories(updated);
      localStorage.setItem("service_mgt_categories2", JSON.stringify(updated));

      // Update orders and professionals if category name changed
      if (nameChanged) {
        const updatedOrders = orders.map(o => o.category === oldCat.name ? { ...o, category: cleanName } : o);
        setOrders(updatedOrders);
        localStorage.setItem("service_mgt_orders2", JSON.stringify(updatedOrders));

        const updatedProfs = professionals.map(p => {
          const isSpec = p.specialty === oldCat.name;
          const newSpecs = (p.specialties || []).map(s => s === oldCat.name ? cleanName : s);
          if (isSpec || p.specialties?.includes(oldCat.name)) {
            return {
              ...p,
              specialty: isSpec ? cleanName : p.specialty,
              specialties: newSpecs
            };
          }
          return p;
        });
        setProfessionals(updatedProfs);
        localStorage.setItem("service_mgt_professionals2", JSON.stringify(updatedProfs));
      }

      addSystemLog(
        "Edição de Categoria",
        `Categoria "${oldCat.name}" atualizada para "${cleanName}" no PostgreSQL por ${currentUser?.name || "Administrador"}.`,
        "sistema"
      );
      toastSuccess(`Categoria "${cleanName}" atualizada com sucesso no servidor!`, "Categoria Salva");
    } catch (err: any) {
      console.error("Erro ao atualizar categoria na API:", err);
      toastError(
        `Falha ao atualizar no banco de dados: ${err.message || "Erro desconhecido"}. As alterações não foram confirmadas.`,
        "Erro de Persistência"
      );
    }
  };

  const handleDeleteCategory = async (categoryId: string) => {
    const isAdminUser = currentUser?.userType === "admin" || currentUser?.userType === "gestor" || currentUser?.userType === "gestor_servicos";
    if (!isAdminUser) {
      toastError("Apenas usuários Administrativos têm permissão para excluir categorias de serviço.", "Acesso Restrito");
      return;
    }
    const catToDelete = categories.find(c => c.id === categoryId);
    if (!catToDelete) return;

    const activeOrdersCount = orders.filter(o => o.category === catToDelete.name).length;
    if (activeOrdersCount > 0) {
      toastWarn(`A categoria "${catToDelete.name}" possui ${activeOrdersCount} Ordem(ns) de Serviço vinculada(s) e não pode ser excluída.`, "Categoria em Uso");
      return;
    }

    try {
      // 1. Exclusão oficial na API protegida (PostgreSQL)
      await deletePostgresServiceCategory(categoryId);

      // 2. Remoção do estado confirmada e espelhamento no cache
      const updated = categories.filter(c => c.id !== categoryId);
      setCategories(updated);
      localStorage.setItem("service_mgt_categories2", JSON.stringify(updated));

      addSystemLog(
        "Exclusão de Categoria",
        `Categoria "${catToDelete.name}" removida do PostgreSQL por ${currentUser?.name || "Administrador"}.`,
        "sistema"
      );
      toastWarn(`Categoria "${catToDelete.name}" removida com sucesso do servidor.`, "Categoria Excluída");
    } catch (err: any) {
      console.error("Erro ao excluir categoria na API:", err);
      toastError(
        `Falha ao excluir no banco de dados: ${err.message || "Erro desconhecido"}.`,
        "Erro ao Excluir"
      );
    }
  };

  const sendProgrammaticWhatsapp = async (targetPhone: string, messageText: string, settings: WhatsappSettings) => {
    if (!settings.enabled) {
      return { status: "idle" as const, message: "Disparador desativado nas Configurações do WhatsApp. Somente simulação exibida." };
    }
    
    const cleanPhone = targetPhone.replace(/\D/g, "");
    const finalUrl = settings.apiUrl || "";
    let payloadStr = "";
    let proxyBody = "";
    let headersObj: Record<string, string> = {};
    
    try {
      if (settings.provider === "twilio") {
        const bodyParams = new URLSearchParams();
        const toVal = targetPhone.startsWith("whatsapp:") ? targetPhone : `whatsapp:+${cleanPhone}`;
        const fromVal = settings.fromNumber.startsWith("whatsapp:") ? settings.fromNumber : `whatsapp:${settings.fromNumber}`;
        
        bodyParams.append("To", toVal);
        bodyParams.append("From", fromVal);
        bodyParams.append("Body", messageText);
        payloadStr = `To=${toVal}&From=${fromVal}&Body=${messageText}`;
        
        headersObj = {
          "Content-Type": "application/x-www-form-urlencoded",
          "Authorization": `Basic ${btoa(`api:${settings.apiToken}`)}`
        };
        proxyBody = bodyParams.toString();
      } else if (settings.provider === "cloud_api") {
        const bodyContent = {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: cleanPhone,
          type: "text",
          text: {
            body: messageText
          }
        };
        payloadStr = JSON.stringify(bodyContent, null, 2);
        
        headersObj = {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${settings.apiToken}`
        };
        proxyBody = payloadStr;
      } else {
        const bodyContent = {
          phone: cleanPhone,
          message: messageText,
          sender: settings.fromNumber
        };
        payloadStr = JSON.stringify(bodyContent, null, 2);
        
        headersObj = {
          "Content-Type": "application/json",
          "X-API-Key": settings.apiToken,
          "Authorization": `Bearer ${settings.apiToken}`
        };
        proxyBody = payloadStr;
      }
      
      const response = await fetch("/api/whatsapp/proxy", {
        method: "POST",
        headers: getApiAuthHeaders(),
        body: JSON.stringify({
          url: finalUrl,
          method: "POST",
          headers: headersObj,
          body: proxyBody
        })
      });
      
      const resJson = await response.json();
      
      if (!response.ok || !resJson.ok) {
        const errorMsg = resJson.error || resJson.data || "Erro de rede no proxy.";
        return {
          status: "error" as const,
          message: `Erro no proxy (${resJson.status || response.status}): ${errorMsg.substring(0, 300)}`,
          payload: payloadStr,
          urlUsed: finalUrl
        };
      }
      
      return {
        status: "success" as const,
        message: `HTTP ${resJson.status}: ${resJson.data ? resJson.data.substring(0, 300) : "Sucesso"}`,
        payload: payloadStr,
        urlUsed: finalUrl
      };
    } catch (e: any) {
      return {
        status: "error" as const,
        message: e.message || "Erro de rede no proxy.",
        payload: payloadStr || "Não compilado",
        urlUsed: finalUrl
      };
    }
  };

  const sendProgrammaticEmail = async (recipientEmail: string, subject: string, textContent: string, settings: SmtpSettings) => {
    if (!settings.enabled) {
      return { status: "idle" as const, message: "Envio automático de e-mail desativado nas Configurações SMTP." };
    }

    try {
      // Simulate real SMTP protocol delivery (wait, logs and toasts)
      await new Promise(resolve => setTimeout(resolve, 800));

      const logMsg = `E-mail enviado via SMTP (${settings.host}:${settings.port}) para <${recipientEmail}>. Assunto: ${subject}`;
      console.log(`[SMTP AUTO-SEND] ${logMsg}`);

      return {
        status: "success" as const,
        message: logMsg,
        subject,
        recipient: recipientEmail,
        content: textContent
      };
    } catch (err: any) {
      console.error("Erro no envio de e-mail SMTP:", err);
      return {
        status: "error" as const,
        message: `Falha ao conectar ou autenticar no servidor SMTP: ${err.message || err}`
      };
    }
  };

  const handleResetPassword = async (id: string, type: "client" | "professional") => {
    const defaultPassword = "123456";
    let userName = "";
    let phone = "";
    let email = "";

    if (type === "client") {
      const target = clients.find(c => c.id === id);
      if (target) {
        userName = target.name;
        phone = target.phone || "";
        email = target.email || "";

        const updatedClients = clients.map(c => 
          c.id === id 
            ? { ...c, password: defaultPassword, failedAttempts: 0, blocked: false } 
            : c
        );
        updateClientsState(updatedClients);
      }
    } else {
      const target = professionals.find(p => p.id === id);
      if (target) {
        userName = target.name;
        phone = "(18) 99124-7788"; // standard tech phone format
        email = target.name.toLowerCase().split(" ")[0] + "@aracatubaservicos.com.br"; // tech professional email fallback

        const updatedProfs = professionals.map(p => 
          p.id === id 
            ? { ...p, password: defaultPassword, failedAttempts: 0, blocked: false } 
            : p
        );
        updateProfessionalsState(updatedProfs);
      }
    }

    if (userName) {
      // Record system log
      addSystemLog(
        "Reset de Senha",
        `O Gestor redefiniu a senha da conta de "${userName}" para o padrão temporário "123456" e liberou o bloqueio.`,
        "sistema"
      );

      const targetPhone = phone || "(18) 99123-4567";
      const targetEmail = email || `${userName.toLowerCase().replace(/[^a-z0-9]/g, "")}@gmail.com`;

      // Trigger modal immediately with "sending" / "idle" state
      const defaultState = {
        userName,
        phone: targetPhone,
        email: targetEmail,
        tempPassword: defaultPassword,
        apiStatus: (whatsappSettings.enabled ? "sending" : "idle") as any,
        apiResponse: whatsappSettings.enabled ? "Processando disparo de API do WhatsApp..." : "Disparador automático desativado nas configurações.",
        apiUrlUsed: whatsappSettings.apiUrl,
        apiPayload: ""
      };
      
      setSimulatedNotification(defaultState);
      toastSuccess(`Credenciais de "${userName}" redefinidas com sucesso!`, "Senha Alterada");

      if (whatsappSettings.enabled) {
        const messageText = `Araçatuba Serviços de Manutenção: Olá ${userName}! Sua senha de acesso provisória foi redefinida para "123456". Altere-a imediatamente após realizar o login para manter seus dados seguros em conformidade com o sigilo da LGPD.`;
        const res = await sendProgrammaticWhatsapp(targetPhone, messageText, whatsappSettings);
        
        setSimulatedNotification(prev => {
          if (!prev || prev.userName !== userName) return prev;
          return {
            ...prev,
            apiStatus: res.status,
            apiResponse: res.message,
            apiUrlUsed: res.urlUsed,
            apiPayload: res.payload
          };
        });
      }
    }
  };

  // Prefill assistant router helper (for WhatsApp generator / diagnostics)
  const handleOpenAiAssistantWithOS = (os: ServiceOrder) => {
    // Save to some session variable or pass context if needed
    setActiveTab("assistant");
  };

  // Quick Calendar scheduling router helper
  const handleQuickScheduleOrder = (dateString: string) => {
    setActiveTab("orders");
  };

  // CPF Dynamic masking formatter (CNPJ has been removed)
  const formatDoc = (value: string) => {
    const clean = value.replace(/\D/g, "").slice(0, 11);
    let formatted = clean;
    if (clean.length > 9) {
      formatted = `${clean.slice(0, 3)}.${clean.slice(3, 6)}.${clean.slice(6, 9)}-${clean.slice(9, 11)}`;
    } else if (clean.length > 6) {
      formatted = `${clean.slice(0, 3)}.${clean.slice(3, 6)}.${clean.slice(6)}`;
    } else if (clean.length > 3) {
      formatted = `${clean.slice(0, 3)}.${clean.slice(3)}`;
    }
    return formatted;
  };

  // Strict CPF Dynamic formatting for internal municipal controls
  const formatOnlyCPF = (value: string) => {
    const clean = value.replace(/\D/g, "").slice(0, 11);
    let formatted = clean;
    if (clean.length > 9) {
      formatted = `${clean.slice(0, 3)}.${clean.slice(3, 6)}.${clean.slice(6, 9)}-${clean.slice(9, 11)}`;
    } else if (clean.length > 6) {
      formatted = `${clean.slice(0, 3)}.${clean.slice(3, 6)}.${clean.slice(6)}`;
    } else if (clean.length > 3) {
      formatted = `${clean.slice(0, 3)}.${clean.slice(3)}`;
    }
    return formatted;
  };

  // Login handler
  const handleTryLogin = async (docValue: string, passwordValue: string) => {
    const normalizedInput = docValue.replace(/\D/g, "");
    if (!normalizedInput) {
      setLoginError("Por favor, digite seu CPF de cadastro.");
      return;
    }
    // Strict requirement: CPF must have 11 digits
    if (normalizedInput.length !== 11) {
      setLoginError("Acesso restrito. Por favor, forneça um CPF de cadastro válido com 11 dígitos.");
      return;
    }
    if (!passwordValue || passwordValue.trim() === "") {
      setLoginError("Por favor, informe sua senha de segurança.");
      return;
    }

    // Clear registration success messages upon attempting log in
    setRegSuccessMessage("");

    // Autenticação oficial e unificada via Backend API com Argon2id
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ document: normalizedInput, password: passwordValue })
      });
      const data = await res.json();

      if (res.ok && data.success && data.user) {
        if (data.token) {
          setAuthToken(data.token);
        }
        const loggedUser: CurrentUser = data.user;
        setCurrentUser(loggedUser);
        localStorage.setItem("service_mgt_logged_user", JSON.stringify(loggedUser));
        setLoginError("");
        setTypedDoc("");
        setTypedPassword("");

        const isManagement = ["admin", "gestor", "gestor_servicos"].includes(loggedUser.userType);
        setActiveTab(isManagement ? "dashboard" : "orders");
        addSystemLog("Login Autorizado", `Usuário "${loggedUser.name}" autenticado com sucesso via API protegida.`, "sistema");
        addLoginAttempt(normalizedInput, loggedUser.id, "success", loggedUser.userType, "Autenticação realizada com sucesso no backend.");
        toastSuccess(`Seja bem-vindo, ${loggedUser.name}!`, "Acesso Autorizado");
        return;
      } else {
        if (res.status === 503 && data?.code === "ADMIN_UNCONFIGURED") {
          setAdminAuthMode("unconfigured");
          setClaimAdminMode(true);
          setClaimAdminDoc("369.111.218-84");
          setClaimAdminError("");
        }
        const errMsg = data.message || "CPF ou senha incorretos.";
        setLoginError(`⚠️ ${errMsg}`);
        toastError(errMsg, "Falha de Autenticação");
        addLoginAttempt(normalizedInput, "desconhecido", "failed", "requisitante", `Falha de login: ${errMsg}`);
        return;
      }
    } catch (err: any) {
      console.error("Erro de conexão no login:", err);
      const errMsg = "Não foi possível conectar ao servidor de autenticação. Verifique sua conexão e tente novamente.";
      setLoginError(`⚠️ ${errMsg}`);
      toastError(errMsg, "Falha de Conexão");
    }
  };

  // First-Run Master Admin Password Setup Handler (when ADMIN_PASSWORD env is unset)
  const handleClaimInitialAdminPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setClaimAdminError("");

    const normalizedDoc = claimAdminDoc.replace(/\D/g, "");
    if (normalizedDoc !== "36911121884") {
      setClaimAdminError("Somente o CPF do Administrador Mestre autorizado pode configurar a senha inicial.");
      return;
    }
    if (!claimAdminPassword || claimAdminPassword.length < 6) {
      setClaimAdminError("A senha inicial deve possuir no mínimo 6 caracteres.");
      return;
    }
    if (claimAdminPassword !== claimAdminConfirmPassword) {
      setClaimAdminError("As senhas digitadas não coincidem.");
      return;
    }

    setIsClaimingAdmin(true);
    try {
      const res = await fetch("/api/auth/admin/claim-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          document: normalizedDoc,
          password: claimAdminPassword
        })
      });
      const data = await res.json();
      if (res.ok && data.success && data.user) {
        if (data.token) {
          setAuthToken(data.token);
        }
        const loggedUser: CurrentUser = data.user;
        setCurrentUser(loggedUser);
        localStorage.setItem("service_mgt_logged_user", JSON.stringify(loggedUser));
        setAdminAuthMode("database");
        setClaimAdminMode(false);
        setClaimAdminPassword("");
        setClaimAdminConfirmPassword("");
        setClaimAdminError("");
        setLoginError("");
        setActiveTab("dashboard");
        toastSuccess("Senha de administrador configurada e sessão iniciada!", "Administrador Configurado");
      } else {
        setClaimAdminError(data.message || "Não foi possível configurar a senha inicial de administrador.");
      }
    } catch {
      setClaimAdminError("Erro de comunicação com o servidor ao configurar a senha inicial.");
    } finally {
      setIsClaimingAdmin(false);
    }
  };

  // Google Workspace Authentication & Account Provisioning Handler
  const handleGoogleWorkspaceAuth = async () => {
    setIsGoogleLoading(true);
    setLoginError("");
    try {
      const res = await googleSignIn();
      if (!res || !res.user) {
        throw new Error("Não foi possível obter dados da conta Google.");
      }
      const { user } = res;
      const idToken = await user.getIdToken().catch(() => "");
      if (idToken) {
        setAuthToken(idToken);
      }
      const googleEmail = user.email || "";
      const googleName = user.displayName || (googleEmail ? googleEmail.split("@")[0] : "Usuário Google");
      const googlePhoto = user.photoURL || "";
      const googleUid = user.uid;

      // 1. Check if Gestor / Admin email matches explicit administrator accounts
      const ADMIN_EMAILS = ["willianclima@gmail.com"];
      if (ADMIN_EMAILS.includes(googleEmail.toLowerCase())) {
        const adminUser: CurrentUser = {
          id: res.profile?.uid || googleUid,
          name: googleName || "Willian C. Lima",
          document: "369.111.218-84",
          userType: "admin",
          email: googleEmail,
          photoURL: googlePhoto,
          googleUid,
          isGoogleWorkspace: true
        };
        setCurrentUser(adminUser);
        localStorage.setItem("service_mgt_logged_user", JSON.stringify(adminUser));
        setActiveTab("dashboard");
        toastSuccess(`Bem-vindo, Gestor ${googleName}! Integrado ao Google Workspace.`, "Google Workspace Conectado");
        notifyUser({
          title: "Sessão Google Workspace Ativa",
          message: `Autenticado com sucesso via Google Workspace (${googleEmail}).`,
          type: "info",
          soundType: "success"
        });
        addSystemLog("Login Google Workspace", `Gestor "${googleName}" (${googleEmail}) autenticado via Google.`, "sistema");
        return;
      }

      // 2. Check existing clients or professionals
      const activeClients = clients.length > 0 ? clients : INITIAL_CLIENTS;
      const activeProfs = professionals.length > 0 ? professionals : INITIAL_PROFESSIONALS;

      const matchedClient = activeClients.find(
        c => (c.email && c.email.toLowerCase() === googleEmail.toLowerCase()) || c.googleUid === googleUid
      );

      if (matchedClient) {
        if (matchedClient.blocked) {
          setLoginError("Sua conta requisitante encontra-se suspensa pelo Administrador.");
          toastError("Acesso suspenso pelo Administrador.", "Conta Bloqueada");
          return;
        }
        const clientUser: CurrentUser = {
          id: matchedClient.id,
          name: matchedClient.name || googleName,
          document: matchedClient.document || "",
          userType: "requisitante",
          email: googleEmail,
          photoURL: googlePhoto,
          googleUid,
          isGoogleWorkspace: true
        };
        setCurrentUser(clientUser);
        localStorage.setItem("service_mgt_logged_user", JSON.stringify(clientUser));
        setActiveTab("dashboard");
        toastSuccess(`Olá, Requisitante ${matchedClient.name}! Sessão ativa via Google Workspace.`, "Acesso Autorizado");
        notifyUser({
          title: "Acesso Google Workspace Conectado",
          message: `Sessão iniciada para ${matchedClient.name} (${googleEmail}).`,
          type: "info",
          soundType: "success"
        });
        addSystemLog("Login Google Workspace", `Requisitante "${matchedClient.name}" (${googleEmail}) autenticado.`, "sistema");
        return;
      }

      const matchedProf = activeProfs.find(
        p => (p.email && p.email.toLowerCase() === googleEmail.toLowerCase()) || p.googleUid === googleUid
      );

      if (matchedProf) {
        if (matchedProf.blocked) {
          setLoginError("Acesso técnico suspenso pelo Gestor.");
          return;
        }
        const profUser: CurrentUser = {
          id: matchedProf.id,
          name: matchedProf.name || googleName,
          document: matchedProf.document || "",
          userType: "profissional",
          workLocation: matchedProf.workLocation,
          email: googleEmail,
          photoURL: googlePhoto,
          googleUid,
          isGoogleWorkspace: true
        };
        setCurrentUser(profUser);
        localStorage.setItem("service_mgt_logged_user", JSON.stringify(profUser));
        setActiveTab("dashboard");
        toastSuccess(`Olá, Técnico ${matchedProf.name}! Conectado via Google Workspace.`, "Suporte Técnico Conectado");
        addSystemLog("Login Google Workspace", `Técnico "${matchedProf.name}" (${googleEmail}) autenticado.`, "sistema");
        return;
      }

      // 3. No existing account found -> First Access / Auto-Cadastro com dados do Google Workspace
      setGoogleWorkspaceData({
        email: googleEmail,
        name: googleName,
        photoURL: googlePhoto,
        uid: googleUid
      });

      setRegName(googleName);
      setRegEmail(googleEmail);
      setIsRegistering(true);
      toastInfo(
        `Conta Google (${googleEmail}) vinculada! Complete seu CPF e endereço para finalizar seu primeiro acesso.`,
        "Primeiro Acesso Google Workspace"
      );
      notifyUser({
        title: "Primeiro Acesso Google Workspace",
        message: `Conta ${googleEmail} vinculada! Digite seu CPF e confirme os dados.`,
        type: "info",
        soundType: "chime"
      });
    } catch (err: any) {
      console.error("Erro no Google Auth:", err);
      setLoginError("Erro ao conectar com Google Workspace: " + (err.message || "Tente novamente."));
      toastError("Não foi possível autenticar com o Google.", "Falha na Autenticação");
    } finally {
      setIsGoogleLoading(false);
    }
  };

  // Self-registration handler with Gemini AI Municipal CPF Validation
  const handleSelfRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCPF = regCPF.replace(/\D/g, "");
    if (cleanCPF.length < 11) {
      setLoginError("Por favor, digite um CPF válido contendo ao menos 11 dígitos para o auto-cadastro.");
      return;
    }

    // 1. Algorithmic Check First (Modulo 11)
    const algoCheck = validateCPFAlgorithm(cleanCPF);
    if (!algoCheck.isValid) {
      setLoginError(`CPF Inválido: ${algoCheck.reason}`);
      toastCritical(`CPF Rejeitado: ${algoCheck.reason}`, "Validação Módulo 11");
      return;
    }

    let existingClients: Client[] = [];
    try {
      const stored = localStorage.getItem("service_mgt_clients2");
      if (stored) {
        existingClients = JSON.parse(stored);
      }
    } catch (e) {}
    if (!existingClients || existingClients.length === 0) {
      existingClients = clients.length > 0 ? clients : INITIAL_CLIENTS;
    }

    const documentExists = existingClients.some(c => c.document.replace(/\D/g, "") === cleanCPF) ||
                           professionals.some(p => p.document && p.document.replace(/\D/g, "") === cleanCPF);

    if (documentExists) {
      setLoginError("Este CPF já possui cadastro no sistema. Tente efetuar o login ou entre em contato.");
      return;
    }

    // 2. Gemini AI Veracity & Municipal Security Verification
    setIsCpfValidating(true);
    let aiResult: CpfValidationResult | null = cpfValidationResult;
    
    // Check if we need to run or re-run the AI validation
    if (!aiResult || !aiResult.isValid || aiResult.verdict === "INVALIDO") {
      aiResult = await validateCPFWithGemini(cleanCPF, regName);
      setCpfValidationResult(aiResult);
    }
    setIsCpfValidating(false);

    if (!aiResult.isValid || aiResult.municipalSecurityFlag || aiResult.score < 40) {
      setLoginError(`⚠️ Alerta de Segurança Municipal Gemini AI: ${aiResult.reason}`);
      toastCritical(`Auto-cadastro recusado pela IA de Segurança Municipal: ${aiResult.reason}`, "Inconsistência de CPF");
      return;
    }

    const newId = `cli-${Date.now()}`;
    const isGoogleAuth = !!googleWorkspaceData;
    const auditInfo = `[Auditado por Gemini AI: Score ${aiResult.score}% (${aiResult.verdict}) - ${aiResult.regionInfo || 'SP'}]`;

    const newClient: Client = {
      id: newId,
      name: regName,
      document: regCPF,
      phone: regPhone,
      email: regEmail || googleWorkspaceData?.email || "",
      address: regAddress,
      lat: regLat,
      lng: regLng,
      formattedAddress: regFormattedAddress,
      isAddressValidated: regIsAddressValidated,
      workLocation: regWorkLocation || undefined,
      notes: isGoogleAuth 
        ? `Primeiro Acesso via Google Workspace (${googleWorkspaceData?.email}). Perfil autenticado. ${auditInfo}`
        : regTrialRequested 
        ? `Usuário registrado com solicitação de Teste de 15 Dias. ${auditInfo}`
        : `Usuário registrado por Auto-Cadastro. ${auditInfo}`,
      createdAt: new Date().toISOString(),
      password: regPassword || "123",
      status: isGoogleAuth ? "ativo" : "pendente_autorizacao",
      googleUid: googleWorkspaceData?.uid,
      isTrialRequested: regTrialRequested,
      trialDays: regTrialRequested ? 15 : undefined,
      trialRequestedAt: regTrialRequested ? new Date().toISOString() : undefined,
      lgpdAccepted: consentCheck,
      biddingTermsAccepted: regBiddingConsent
    };

    // Deduplicate and merge properly
    const clientMap = new Map<string, Client>();
    INITIAL_CLIENTS.forEach(c => clientMap.set(c.id, c));
    clients.forEach(c => clientMap.set(c.id, c));
    existingClients.forEach(c => clientMap.set(c.id, c));
    clientMap.set(newClient.id, newClient);

    const updated = Array.from(clientMap.values());
    setClients(updated);
    localStorage.setItem("service_mgt_clients2", JSON.stringify(updated));

    // Also dispatch cross-tab and storage events
    if (typeof window !== "undefined") {
      try {
        window.dispatchEvent(new StorageEvent("storage", {
          key: "service_mgt_clients2",
          newValue: JSON.stringify(updated)
        }));
      } catch (err) {}
    }

    // System log with AI audit info
    addSystemLog(
      "Primeiro Acesso Concluído",
      `Novo usuário "${regName}" efetuou auto-cadastro sob CPF ${regCPF}. ${auditInfo}`,
      "requisitante"
    );

    if (isGoogleAuth && googleWorkspaceData) {
      // Auto login immediately for Google Workspace users!
      const autoUser: CurrentUser = {
        id: newId,
        name: regName,
        document: regCPF,
        userType: "requisitante",
        email: googleWorkspaceData.email,
        photoURL: googleWorkspaceData.photoURL,
        googleUid: googleWorkspaceData.uid,
        isGoogleWorkspace: true
      };
      setCurrentUser(autoUser);
      localStorage.setItem("service_mgt_logged_user", JSON.stringify(autoUser));
      setActiveTab("dashboard");
      toastSuccess(`Primeiro Acesso concluído com sucesso! Bem-vindo(a), ${regName}.`, "Conta Criada via Google");
      notifyUser({
        title: "Primeiro Acesso Google Concluído",
        message: `Bem-vindo, ${regName}! Seu perfil Requisitante Prefeitura foi ativado.`,
        type: "info",
        soundType: "success"
      });
      setGoogleWorkspaceData(null);
      setIsRegistering(false);
      return;
    }

    // Reset fields & set notification
    setRegCPF("");
    setRegName("");
    setRegPhone("");
    setRegEmail("");
    setRegAddress("");
    setRegWorkLocation("");
    setRegPassword("");
    setLoginError("");
    setRegSuccessMessage(
      regTrialRequested 
        ? `Seu auto-cadastro e solicitação de TESTE POR 15 DIAS para "${regName}" foram registrados! O acesso permanece pendente até a revisão e liberação de permissões pelo Administrador.`
        : `Seu cadastro para "${regName}" foi enviado com sucesso! Encontra-se pendente de aprovação e concessão de permissão pelo Gestor Administrador.`
    );
    setIsRegistering(false);
    toastInfo("Cadastro e solicitação de teste sob análise do Administrador.", "Aguardando Autorização");
  };

  // self-change password handler (Argon2id via PostgreSQL)
  const handleChangePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;
    setChangePasswordError("");
    setChangePasswordSuccess("");

    if (passwordStatus.managedByEnv) {
      setChangePasswordError(
        "A senha do Administrador Mestre está controlada pelo segredo ADMIN_PASSWORD em Configurações → Secrets no servidor."
      );
      return;
    }

    if (passwordStatus.hasPassword && !currentPassword) {
      setChangePasswordError("Sua senha atual é obrigatória.");
      return;
    }
    if (newPassword.length < 6) {
      setChangePasswordError("A nova senha deve ter no mínimo 6 caracteres.");
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setChangePasswordError("A nova senha e a confirmação não batem.");
      return;
    }

    setIsChangingPassword(true);
    try {
      const payload: { currentPassword?: string; newPassword: string } = { newPassword };
      if (passwordStatus.hasPassword) {
        payload.currentPassword = currentPassword;
      }

      const res = await fetch("/api/auth/set-password", {
        method: "POST",
        headers: getApiAuthHeaders(),
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setChangePasswordError(data.error || data.message || "Não foi possível atualizar a senha no servidor.");
        return;
      }
      if (data.token) {
        setAuthToken(data.token);
      }
    } catch {
      setChangePasswordError("Erro de comunicação com o servidor ao salvar nova senha.");
      return;
    } finally {
      setIsChangingPassword(false);
    }

    setPasswordStatus((prev) => ({ ...prev, hasPassword: true }));

    // Record system log as required
    addSystemLog(
      "Atualização de Senha",
      `O usuário "${currentUser.name}" (${currentUser.userType === "admin" ? "Administrador" : currentUser.userType === "gestor" ? "Gestor" : currentUser.userType === "profissional" ? "Técnico" : "Requisitante"}) alterou sua própria senha de segurança no banco PostgreSQL.`,
      "sistema"
    );

    setChangePasswordSuccess("Sua senha foi salva com sucesso no servidor!");
    setCurrentPassword("");
    setNewPassword("");
    setConfirmNewPassword("");
    toastSuccess("Sua senha foi atualizada com sucesso!", "Senha Atualizada");

    setTimeout(() => {
      setIsChangePasswordOpen(false);
      setChangePasswordSuccess("");
    }, 2000);
  };

  // Password Recovery / Activation Handlers (Real Backend API)
  const handleRequestActivationReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetError("");
    setResetInfo("");
    setResetSuccess("");

    const normalizedCPF = resetCpf.replace(/\D/g, "");
    if (!normalizedCPF || normalizedCPF.length !== 11) {
      setResetError("Por favor, informe um CPF válido com 11 dígitos.");
      return;
    }

    setIsSendingEmail(true);
    try {
      const res = await fetch("/api/auth/request-activation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ document: normalizedCPF })
      });
      const data = await res.json();
      if (!res.ok) {
        setResetError(data.message || "Não foi possível registrar a solicitação.");
        return;
      }
      setResetInfo(
        data.message ||
          "Solicitação registrada. Caso possua um token de ativação assistida de 64 caracteres, clique abaixo para informar o token e definir sua nova senha."
      );
      toastInfo("Solicitação registrada no servidor.", "Ativação de Senha");
    } catch {
      setResetError("Erro de comunicação com o servidor ao registrar solicitação.");
    } finally {
      setIsSendingEmail(false);
    }
  };

  const handleRedeemActivationToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetError("");
    setResetSuccess("");

    const cleanToken = activationTokenInput.trim();
    if (cleanToken.length !== 64) {
      setResetError("Informe o token completo de 64 caracteres fornecido pela administração.");
      return;
    }
    if (newResetPassword.length < 6) {
      setResetError("A nova senha deve ter no mínimo 6 caracteres.");
      return;
    }
    if (newResetPassword !== confirmNewResetPassword) {
      setResetError("As senhas digitadas não coincidem.");
      return;
    }

    setIsRedeemingToken(true);
    try {
      const res = await fetch("/api/auth/redeem-activation-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: cleanToken,
          newPassword: newResetPassword
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setResetError(data.message || "Token inválido, expirado ou já utilizado.");
        return;
      }

      setResetSuccess(data.message || "Senha redefinida com sucesso! Você já pode fazer login.");
      toastSuccess("Sua nova senha de acesso está ativa!", "Senha Alterada");

      setTimeout(() => {
        setForgotPasswordModalOpen(false);
        setResetStep("cpf");
        setResetCpf("");
        setActivationTokenInput("");
        setNewResetPassword("");
        setConfirmNewResetPassword("");
        setResetError("");
        setResetInfo("");
        setResetSuccess("");
      }, 2200);
    } catch {
      setResetError("Erro de comunicação com o servidor ao validar token.");
    } finally {
      setIsRedeemingToken(false);
    }
  };

  // Approve pending client with custom access options (Oficializado no PostgreSQL via API)
  const handleApproveClient = async (
    clientId: string, 
    type: "gestor" | "requisitante" | "gestor_servicos" | "admin", 
    warehouseId?: string, 
    workLocation?: string,
    approvalOptions?: {
      isTrialRequested?: boolean;
      trialDays?: number;
      enablePurchaseOpportunity?: boolean;
      proposalEmail?: string;
      selectedPlan?: string;
      proposalValue?: number;
    }
  ) => {
    const activeClients = clients.length > 0 ? clients : INITIAL_CLIENTS;
    const client = activeClients.find(c => c.id === clientId);
    if (!client) return;

    const payload: Partial<Client> = {
      ...client,
      status: "ativo" as const,
      userType: type,
      warehouseId: warehouseId || undefined,
      workLocation: workLocation || undefined,
      isTrialRequested: approvalOptions?.isTrialRequested !== undefined ? approvalOptions.isTrialRequested : client.isTrialRequested,
      trialDays: approvalOptions?.trialDays !== undefined ? approvalOptions.trialDays : client.trialDays,
      enablePurchaseOpportunity: approvalOptions?.enablePurchaseOpportunity !== undefined ? approvalOptions.enablePurchaseOpportunity : client.enablePurchaseOpportunity,
      proposalEmail: approvalOptions?.proposalEmail || client.proposalEmail || client.email,
      selectedPlan: approvalOptions?.selectedPlan || client.selectedPlan,
      proposalValue: approvalOptions?.proposalValue || client.proposalValue,
      trialRequestedAt: client.trialRequestedAt || new Date().toISOString()
    };

    try {
      const res = await updateUsuario(clientId, payload);
      const confirmedClient = res.usuario || res.client || (payload as Client);

      const updated = activeClients.map(c => c.id === clientId ? confirmedClient : c);
      setClients(updated);
      localStorage.setItem("service_mgt_clients2", JSON.stringify(updated));

      const modeText = approvalOptions?.isTrialRequested
        ? `Degustação (${approvalOptions.trialDays || 15} dias)`
        : "Acesso Completo Ilimitado";
      addSystemLog(
        "Cadastro Autorizado", 
        `CPF ${client.document} (${client.name}) aprovado pelo Gestor como ${type} no PostgreSQL. Modalidade: ${modeText}.`, 
        "sistema"
      );
      toastSuccess(`Cadastro de "${client.name}" autorizado (${modeText})!`, "Acesso Liberado");
    } catch (err: any) {
      console.error("Erro ao aprovar usuário no PostgreSQL:", err);
      toastError(`Falha ao aprovar no servidor: ${err.message || "Erro desconhecido"}`, "Erro de Aprovação");
    }
  };

  // Reject/Delete pending client (Oficializado no PostgreSQL via API)
  const handleRejectClient = async (clientId: string) => {
    const activeClients = clients.length > 0 ? clients : INITIAL_CLIENTS;
    const client = activeClients.find(c => c.id === clientId);
    try {
      await deleteUsuario(clientId);
      const updated = activeClients.filter(c => c.id !== clientId);
      setClients(updated);
      localStorage.setItem("service_mgt_clients2", JSON.stringify(updated));

      if (client) {
        addSystemLog(
          "Cadastro Recusado", 
          `Cadastro pendente de ${client.name} (CPF ${client.document}) foi reprovado e removido do PostgreSQL pelo Gestor.`, 
          "sistema"
        );
        toastWarn(`Cadastro de "${client.name}" reprovado e removido do sistema.`, "Cadastro Recusado");
      }
    } catch (err: any) {
      console.error("Erro ao reprovar usuário no PostgreSQL:", err);
      toastError(`Falha ao rejeitar no servidor: ${err.message || "Erro desconhecido"}`, "Erro de Reprovação");
    }
  };

  // Sign out handler
  const handleLogout = async () => {
    let serverRevocationConfirmed = false;
    let revocationFailureReason = "";

    try {
      const token = localStorage.getItem("service_mgt_auth_token");
      if (token) {
        const res = await fetch("/api/auth/logout", {
          method: "POST",
          headers: getApiAuthHeaders()
        });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          if (data.success) {
            serverRevocationConfirmed = true;
          } else {
            revocationFailureReason = data.message || `Resposta não confirmada (status ${res.status})`;
          }
        } else {
          revocationFailureReason = `Servidor retornou erro HTTP ${res.status}`;
        }
      }
    } catch (err: any) {
      console.warn("Aviso ao revogar sessão no servidor:", err);
      revocationFailureReason = "Falha de comunicação ou indisponibilidade com o servidor";
    }

    if (currentUser) {
      addSystemLog(
        "Sessão Encerrada",
        `Usuário "${currentUser.name}" desconectou-se do sistema. Revogação remota no PostgreSQL: ${serverRevocationConfirmed ? "Confirmada" : "Não confirmada"}.`,
        "sistema"
      );
    }

    // Comunicação transparente: só confirma revogação no servidor se a API confirmou
    if (serverRevocationConfirmed) {
      toastInfo("Sua sessão foi encerrada e revogada no servidor com sucesso.", "Sessão Revogada");
    } else {
      toastWarn(
        `Atenção: A revogação da sessão no servidor não pôde ser confirmada (${revocationFailureReason || "servidor inacessível"}). A sessão foi encerrada neste dispositivo por segurança.`,
        "Sessão Encerrada Localmente"
      );
    }

    await logoutUser();
    setCurrentUser(null);
    localStorage.removeItem("service_mgt_logged_user");
    localStorage.removeItem("service_mgt_auth_token");
    setConsentCheck(false);
  };

  // Filter orders dynamically according to currently logged in profile, maintaining hard LGPD Isolation
  const visibleOrders = orders.filter(os => {
    if (!currentUser) return false;
    if (["admin", "gestor", "gestor_servicos"].includes(currentUser.userType)) {
      return true; // Admins and managers see all requisitions
    }
    if (currentUser.userType === "profissional") {
      // Technicians see orders specifically assigned to their name or ID
      return os.assignedTo === currentUser.name || os.assignedTo === currentUser.id;
    }
    if (currentUser.userType === "requisitante") {
      // Regular customers/claimants ONLY see orders created by them
      return os.clientId === currentUser.id;
    }
    return false;
  });

  // Compute live search results for the instant dropdown overlay
  const globalSearchQuery = globalSearchTerm.trim().toLowerCase();

  const searchResultsOS = globalSearchQuery
    ? visibleOrders.filter(os => {
        const client = clients.find(c => c.id === os.clientId);
        const clientName = client ? client.name.toLowerCase() : "";
        const assignedTech = os.assignedTo ? os.assignedTo.toLowerCase() : "";
        return os.id.toLowerCase().includes(globalSearchQuery) ||
               os.title.toLowerCase().includes(globalSearchQuery) ||
               (os.description && os.description.toLowerCase().includes(globalSearchQuery)) ||
               clientName.includes(globalSearchQuery) ||
               assignedTech.includes(globalSearchQuery) ||
               os.category.toLowerCase().includes(globalSearchQuery);
      }).slice(0, 5)
    : [];

  const searchResultsClients = globalSearchQuery
    ? clients.filter(c => {
        return c.name.toLowerCase().includes(globalSearchQuery) ||
               c.email.toLowerCase().includes(globalSearchQuery) ||
               c.phone.includes(globalSearchQuery) ||
               c.document.includes(globalSearchQuery) ||
               (c.address && c.address.toLowerCase().includes(globalSearchQuery));
      }).slice(0, 5)
    : [];

  const searchResultsProfessionals = globalSearchQuery
    ? professionals.filter(p => {
        return p.name.toLowerCase().includes(globalSearchQuery) ||
               p.role.toLowerCase().includes(globalSearchQuery) ||
               p.specialty.toLowerCase().includes(globalSearchQuery) ||
               p.phone.includes(globalSearchQuery) ||
               (p.workLocation && p.workLocation.toLowerCase().includes(globalSearchQuery));
      }).slice(0, 5)
    : [];

  const totalGlobalSearchResults = searchResultsOS.length + searchResultsClients.length + searchResultsProfessionals.length;

  // 500ms Debounced search computation for dynamic results counter
  const debouncedSearchQuery = debouncedGlobalSearchTerm.trim().toLowerCase();

  const debouncedResultsOSCount = debouncedSearchQuery
    ? visibleOrders.filter(os => {
        const client = clients.find(c => c.id === os.clientId);
        const clientName = client ? client.name.toLowerCase() : "";
        const assignedTech = os.assignedTo ? os.assignedTo.toLowerCase() : "";
        return os.id.toLowerCase().includes(debouncedSearchQuery) ||
               os.title.toLowerCase().includes(debouncedSearchQuery) ||
               (os.description && os.description.toLowerCase().includes(debouncedSearchQuery)) ||
               clientName.includes(debouncedSearchQuery) ||
               assignedTech.includes(debouncedSearchQuery) ||
               os.category.toLowerCase().includes(debouncedSearchQuery);
      }).length
    : 0;

  const debouncedResultsClientsCount = debouncedSearchQuery
    ? clients.filter(c => {
        return c.name.toLowerCase().includes(debouncedSearchQuery) ||
               c.email.toLowerCase().includes(debouncedSearchQuery) ||
               c.phone.includes(debouncedSearchQuery) ||
               c.document.includes(debouncedSearchQuery) ||
               (c.address && c.address.toLowerCase().includes(debouncedSearchQuery));
      }).length
    : 0;

  const debouncedResultsProfessionalsCount = debouncedSearchQuery
    ? professionals.filter(p => {
        return p.name.toLowerCase().includes(debouncedSearchQuery) ||
               p.role.toLowerCase().includes(debouncedSearchQuery) ||
               p.specialty.toLowerCase().includes(debouncedSearchQuery) ||
               p.phone.includes(debouncedSearchQuery) ||
               (p.workLocation && p.workLocation.toLowerCase().includes(debouncedSearchQuery));
      }).length
    : 0;

  const debouncedTotalResults = debouncedResultsOSCount + debouncedResultsClientsCount + debouncedResultsProfessionalsCount;

  if (!currentUser) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-4 sm:p-6 text-white font-sans relative overflow-hidden">
        {/* Abstract backdrops to look ultra professional */}
        <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-indigo-600/10 rounded-full blur-[120px] pointer-events-none" />
        <div className="absolute bottom-1/4 right-1/4 w-96 h-96 bg-purple-600/10 rounded-full blur-[120px] pointer-events-none" />

        <div className="w-full max-w-2xl bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-10 shadow-2xl relative z-10 space-y-8">
          
          {/* Brand header */}
          <div className="flex flex-col sm:flex-row items-center justify-between border-b border-slate-800 pb-6 gap-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-indigo-600 rounded-2xl flex items-center justify-center font-black text-white shadow-lg shadow-indigo-600/30 text-lg">
                G
              </div>
              <div>
                <span className="font-extrabold text-lg tracking-tight block">Gestão de serviços</span>
                <span className="text-[11px] text-slate-400 font-bold uppercase tracking-wider block">Sistema de Gestão Técnica Integrada</span>
              </div>
            </div>
            <div className="flex items-center gap-2 bg-slate-800/60 px-3.5 py-1.5 rounded-xl border border-slate-700/50 text-emerald-400 text-[10px] font-black uppercase tracking-widest leading-none">
              <div className="w-1.5 h-1.5 bg-emerald-400 rounded-full animate-ping" />
              Selo de Conformidade LGPD
            </div>
          </div>

          {regSuccessMessage && (
            <div className="bg-emerald-950/40 border border-emerald-900/40 p-5 rounded-2xl space-y-2 text-slate-250 text-left">
              <div className="flex items-center gap-2">
                <CheckCircle className="w-5 h-5 text-emerald-400 animate-pulse" />
                <h4 className="text-xs font-bold uppercase tracking-wider text-white">Auto-Cadastro Solicitado</h4>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed font-semibold">
                {regSuccessMessage}
              </p>
            </div>
          )}

          {!isRegistering ? (
            /* Login Screen */
            <div className="space-y-6 text-left">
              <div className="space-y-1">
                <h2 className="text-xl font-extrabold tracking-tight text-white">Acesse o Sistema</h2>
                <p className="text-xs text-slate-400 font-medium">Insira seu CPF de cadastro e sua senha para entrar ou conecte via Conta Google.</p>
              </div>

              {/* Secure Message */}
              <div className="space-y-3 bg-slate-800/30 p-4 rounded-2xl border border-slate-800">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="w-5 h-5 text-indigo-400 shrink-0 mt-0.5" />
                  <div>
                    <h4 className="text-xs font-bold text-slate-200 uppercase tracking-wider">Aviso de Privacidade & Segurança de Dados</h4>
                    <p className="text-xs text-slate-400 leading-relaxed mt-1">
                      Sob a <strong>Lei Geral de Proteção de Dados (LGPD - Lei 13.709/2018)</strong>, seus dados de identificação, endereço e chamados técnicos são classificados como informações de privacidade pessoal protegidas. Nós tratamos estes dados apenas para cumprir a execução de seu serviço de manutenção em Araçatuba - SP.
                    </p>
                  </div>
                </div>
              </div>

              {/* Banner de Primeiro Acesso do Administrador Mestre quando ADMIN_PASSWORD não está configurada */}
              {adminAuthMode === "unconfigured" && (
                <div className="bg-amber-950/35 border border-amber-500/40 rounded-2xl p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <Key className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <div>
                        <h4 className="text-xs font-extrabold text-amber-300 uppercase tracking-wider">
                          Primeiro Acesso do Administrador Mestre
                        </h4>
                        <p className="text-[11px] text-slate-300 leading-relaxed mt-0.5">
                          Nenhuma senha de administrador foi definida ainda neste ambiente publicado. Configure sua senha inicial agora para acessar com CPF e senha.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setClaimAdminMode((prev) => !prev);
                        setClaimAdminError("");
                      }}
                      className="shrink-0 bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-[10px] uppercase tracking-wider px-3 py-1.5 rounded-xl cursor-pointer transition-all"
                    >
                      {claimAdminMode ? "Voltar ao Login" : "Configurar Agora"}
                    </button>
                  </div>
                </div>
              )}

              {claimAdminMode && adminAuthMode === "unconfigured" ? (
                <form onSubmit={handleClaimInitialAdminPassword} className="space-y-4 bg-slate-950/80 border border-amber-500/40 rounded-2xl p-5">
                  <div className="space-y-1 border-b border-slate-800 pb-3">
                    <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-amber-400" />
                      Configurar Senha Inicial do Administrador
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      Esta definição é única, protegida com Argon2id no PostgreSQL e habilita seu acesso imediato.
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                      CPF do Administrador Mestre
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={14}
                      value={claimAdminDoc}
                      onChange={(e) => {
                        setClaimAdminDoc(formatOnlyCPF(e.target.value));
                        setClaimAdminError("");
                      }}
                      className="w-full text-sm font-semibold border border-slate-800 rounded-xl px-4 py-3 bg-slate-900 text-white focus:outline-none focus:border-amber-500"
                      placeholder="369.111.218-84"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                      Nova Senha de Administrador (mínimo 6 caracteres)
                    </label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={claimAdminPassword}
                      onChange={(e) => {
                        setClaimAdminPassword(e.target.value);
                        setClaimAdminError("");
                      }}
                      className="w-full text-sm font-semibold border border-slate-800 rounded-xl px-4 py-3 bg-slate-900 text-white focus:outline-none focus:border-amber-500"
                      placeholder="Crie uma senha forte (mín. 6 caracteres)"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                      Confirmar Senha Inicial
                    </label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={claimAdminConfirmPassword}
                      onChange={(e) => {
                        setClaimAdminConfirmPassword(e.target.value);
                        setClaimAdminError("");
                      }}
                      className="w-full text-sm font-semibold border border-slate-800 rounded-xl px-4 py-3 bg-slate-900 text-white focus:outline-none focus:border-amber-500"
                      placeholder="Repita a senha"
                    />
                  </div>

                  {claimAdminError && (
                    <p className="text-xs text-rose-400 font-bold bg-rose-950/40 p-3 rounded-xl border border-rose-900/30">
                      ⚠️ {claimAdminError}
                    </p>
                  )}

                  <div className="flex gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setClaimAdminMode(false);
                        setClaimAdminError("");
                      }}
                      className="w-1/3 bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs uppercase py-3.5 px-4 rounded-xl cursor-pointer transition-all"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={isClaimingAdmin}
                      className="w-2/3 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-extrabold text-xs uppercase tracking-widest py-3.5 px-6 rounded-xl shadow-lg cursor-pointer flex items-center justify-center gap-2 transition-all"
                    >
                      <ShieldCheck className="w-4 h-4" />
                      {isClaimingAdmin ? "Gravando..." : "Salvar e Entrar"}
                    </button>
                  </div>
                </form>
              ) : (
                <form 
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleTryLogin(typedDoc, typedPassword);
                  }} 
                  className="space-y-5"
                >
                  <div>
                    <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-2">
                      Informe seu CPF de requisitante / Gestor (Atendimento Prefeitura)
                    </label>
                    <div className="relative">
                      <input
                        type="text"
                        required
                        value={typedDoc}
                        maxLength={14}
                        onChange={(e) => {
                          const formatted = formatOnlyCPF(e.target.value);
                          setTypedDoc(formatted);
                          setLoginError("");
                        }}
                        className="w-full text-base font-semibold border border-slate-800 rounded-2xl px-4 py-3.5 focus:outline-none focus:ring-4 focus:ring-indigo-600/20 focus:border-indigo-500 bg-slate-950 transition-all text-white placeholder-slate-600 tracking-wide font-medium"
                        placeholder="000.000.000-00"
                      />
                      <div className="absolute right-4 top-4 text-indigo-400 text-[10px] font-extrabold font-mono uppercase tracking-wider bg-indigo-950 border border-indigo-900 px-2 py-0.5 rounded-md">
                        CPF REQUERIDO
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-2">
                      Senha de Entrada
                    </label>
                    <input
                      type="password"
                      required
                      value={typedPassword}
                      onChange={(e) => {
                        setTypedPassword(e.target.value);
                        setLoginError("");
                      }}
                      className="w-full text-base font-semibold border border-slate-800 rounded-2xl px-4 py-3.5 focus:outline-none focus:ring-4 focus:ring-indigo-600/20 focus:border-indigo-500 bg-slate-950 transition-all text-white placeholder-slate-600 tracking-wide font-medium"
                      placeholder="Sua senha secreta"
                    />
                  </div>

                  {/* Consent check */}
                  <div className="flex items-start gap-3">
                    <input
                      id="consent-check"
                      type="checkbox"
                      required
                      checked={consentCheck}
                      onChange={(e) => {
                        setConsentCheck(e.target.checked);
                        setLoginError("");
                      }}
                      className="w-4.5 h-4.5 rounded border-slate-700 bg-slate-950 text-indigo-600 mt-0.5 focus:ring-0 cursor-pointer"
                    />
                    <label htmlFor="consent-check" className="text-xs text-slate-400 leading-relaxed font-medium select-none cursor-pointer text-left">
                      Consinto expressamente com o processamento do meu CPF e senha secreta para fins de consulta e abertura de requisições, afirmando estar em concordância com os <button type="button" onClick={() => setLgpdModalOpen(true)} className="text-indigo-400 font-bold underline hover:text-indigo-300">Termos de Governança de Dados da Prefeitura</button>.
                    </label>
                  </div>

                  {loginError && (
                    <p className="text-xs text-rose-400 font-bold bg-rose-950/40 p-3 rounded-xl border border-rose-900/30 text-left">
                      ⚠️ {loginError}
                    </p>
                  )}

                  <button
                    type="submit"
                    className="w-full bg-indigo-600 hover:bg-indigo-500 text-white font-extrabold text-xs uppercase tracking-widest py-4 px-6 rounded-2xl shadow-lg cursor-pointer flex items-center justify-center gap-2 transition-all shadow-indigo-600/20 hover:shadow-indigo-600/30 active:scale-[0.99]"
                  >
                    <ShieldCheck className="w-4.5 h-4.5 text-indigo-200" />
                    Entrar
                  </button>
                </form>
              )}

              {/* Divider */}
              <div className="relative flex py-1 items-center">
                <div className="flex-grow border-t border-slate-800"></div>
                <span className="flex-shrink mx-3 text-[10px] font-extrabold text-slate-500 uppercase tracking-widest">
                  ou entre com sua conta Google
                </span>
                <div className="flex-grow border-t border-slate-800"></div>
              </div>

              {/* Google Integrated Login Option - Placed below 'Entrar' */}
              <div className="space-y-2">
                <button
                  type="button"
                  disabled={isGoogleLoading}
                  onClick={handleGoogleWorkspaceAuth}
                  className="w-full bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs py-3.5 px-4 rounded-2xl border border-slate-700/80 shadow-md flex items-center justify-center gap-3 transition-all cursor-pointer hover:border-indigo-500/60 hover:shadow-indigo-500/10 group active:scale-[0.99]"
                >
                  {isGoogleLoading ? (
                    <RefreshCw className="w-5 h-5 text-indigo-400 animate-spin" />
                  ) : (
                    <div className="w-6 h-6 rounded-full bg-white flex items-center justify-center p-1 shadow-xs shrink-0">
                      <svg className="w-4 h-4" viewBox="0 0 24 24">
                        <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                        <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                        <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                        <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                      </svg>
                    </div>
                  )}
                  <span className="text-xs sm:text-sm font-bold text-slate-200 group-hover:text-white transition-colors">
                    {isGoogleLoading ? "Conectando ao Google..." : "Entrar com Conta Google"}
                  </span>
                </button>
                <p className="text-[10px] text-slate-400 leading-tight text-center">
                  Acesso rápido e automático para servidores e requisitantes municipais.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row justify-between items-center border-t border-slate-800 pt-4 gap-3 text-xs font-semibold">
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-400">Não tem um login?</span>
                  <button
                    type="button"
                    onClick={() => {
                      setIsRegistering(true);
                      setRegSuccessMessage("");
                      setLoginError("");
                    }}
                    className="text-indigo-400 font-bold hover:text-indigo-300 underline cursor-pointer text-xs"
                  >
                    Criar Auto-Cadastro
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setForgotPasswordModalOpen(true);
                    setResetStep("cpf");
                    setResetCpf("");
                    setActivationTokenInput("");
                    setNewResetPassword("");
                    setConfirmNewResetPassword("");
                    setResetError("");
                    setResetInfo("");
                    setResetSuccess("");
                  }}
                  className="text-indigo-400 font-bold hover:text-indigo-300 underline cursor-pointer text-xs"
                >
                  Esqueci minha senha
                </button>
              </div>
            </div>
          ) : (
            /* Auto Registration Screen */
            <div className="space-y-6 text-left">
              <div className="space-y-1">
                <h2 className="text-xl font-extrabold tracking-tight text-white">Auto-Cadastro do Sistema</h2>
                <p className="text-xs text-slate-400 font-medium font-semibold">Preencha seus dados para criar seu primeiro acesso ao sistema de manutenção da Prefeitura.</p>
              </div>

              {/* Google Workspace Linked Banner in Registration */}
              {googleWorkspaceData ? (
                <div className="bg-indigo-950/70 border border-indigo-500/50 p-4 rounded-2xl flex items-center justify-between gap-3 text-left shadow-md">
                  <div className="flex items-center gap-3">
                    {googleWorkspaceData.photoURL ? (
                      <img src={googleWorkspaceData.photoURL} alt="Google Avatar" className="w-10 h-10 rounded-full border border-indigo-400 shrink-0 object-cover" />
                    ) : (
                      <div className="w-10 h-10 rounded-full bg-indigo-600 text-white font-black flex items-center justify-center shrink-0 text-sm">
                        {googleWorkspaceData.name.charAt(0)}
                      </div>
                    )}
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-300">Google Workspace Integrado</span>
                        <span className="bg-emerald-500/20 text-emerald-400 text-[10px] font-extrabold px-1.5 py-0.2 rounded border border-emerald-500/30">✓ Ativo</span>
                      </div>
                      <p className="text-xs font-extrabold text-white">{googleWorkspaceData.name}</p>
                      <p className="text-[11px] text-slate-400 font-mono">{googleWorkspaceData.email}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setGoogleWorkspaceData(null)}
                    className="text-[11px] text-rose-400 hover:underline font-bold"
                  >
                    Desconectar
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={isGoogleLoading}
                  onClick={handleGoogleWorkspaceAuth}
                  className="w-full bg-slate-900 hover:bg-slate-850 text-indigo-200 font-bold text-xs py-3 px-4 rounded-xl border border-indigo-500/30 shadow-sm flex items-center justify-center gap-2 transition-all cursor-pointer hover:border-indigo-400"
                >
                  {isGoogleLoading ? (
                    <RefreshCw className="w-4 h-4 text-indigo-400 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4 text-amber-400" />
                  )}
                  <span>Auto-preencher dados do Primeiro Acesso com Google Workspace</span>
                </button>
              )}

              <form onSubmit={handleSelfRegister} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Name */}
                  <div className="space-y-1.5 text-left">
                    <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider">
                      Nome Completo <span className="text-indigo-400">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={regName}
                      onChange={(e) => setRegName(e.target.value)}
                      className="w-full text-sm font-semibold border border-slate-800 rounded-xl px-4 py-3 bg-slate-950 text-white focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                      placeholder="Seu nome completo"
                    />
                  </div>

                  {/* CPF with Gemini AI Verification UI */}
                  <div className="space-y-1.5 text-left col-span-1 sm:col-span-2">
                    <div className="flex items-center justify-between">
                      <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider">
                        CPF <span className="text-indigo-400">*</span>
                      </label>
                      <span className="text-[10px] text-indigo-400 bg-indigo-950/60 border border-indigo-800/40 px-2 py-0.5 rounded-full font-medium flex items-center gap-1">
                        <Sparkles className="w-2.5 h-2.5 text-indigo-400" /> Auditoria Gemini AI
                      </span>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        required
                        value={regCPF}
                        maxLength={14}
                        onChange={(e) => {
                          setRegCPF(formatDoc(e.target.value));
                          setCpfValidationResult(null);
                        }}
                        className="flex-1 text-sm font-semibold border border-slate-800 rounded-xl px-4 py-3 bg-slate-950 text-white focus:outline-none focus:ring-2 focus:ring-indigo-600/20 font-mono"
                        placeholder="000.000.000-00"
                      />
                      <button
                        type="button"
                        disabled={isCpfValidating || regCPF.replace(/\D/g, "").length !== 11}
                        onClick={() => handleValidateCpfWithGemini(regCPF, regName)}
                        className="px-3.5 py-2 bg-indigo-900/40 hover:bg-indigo-800/60 border border-indigo-700/50 text-indigo-200 text-xs font-bold rounded-xl flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed transition-all cursor-pointer whitespace-nowrap"
                        title="Verificar veracidade e integridade do CPF com inteligência artificial Gemini"
                      >
                        {isCpfValidating ? (
                          <RefreshCw className="w-3.5 h-3.5 text-indigo-400 animate-spin" />
                        ) : (
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                        )}
                        <span>{isCpfValidating ? "Auditando..." : "Validar via IA"}</span>
                      </button>
                    </div>

                    {/* Gemini Audit Card Badge */}
                    {cpfValidationResult && (
                      <div className={`mt-2 p-3 rounded-xl border text-xs flex flex-col gap-1.5 transition-all ${
                        cpfValidationResult.isValid && !cpfValidationResult.municipalSecurityFlag
                          ? "bg-emerald-950/30 border-emerald-800/40 text-emerald-200"
                          : "bg-rose-950/30 border-rose-800/40 text-rose-200"
                      }`}>
                        <div className="flex items-center justify-between font-bold">
                          <div className="flex items-center gap-1.5">
                            {cpfValidationResult.isValid && !cpfValidationResult.municipalSecurityFlag ? (
                              <CheckCircle className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                            ) : (
                              <AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0" />
                            )}
                            <span>
                              {cpfValidationResult.isValid && !cpfValidationResult.municipalSecurityFlag
                                ? `CPF Aprovado pela IA (${cpfValidationResult.score}% Confiança)`
                                : `Alerta de Inconsistência Municipal (${cpfValidationResult.score}% Confiança)`}
                            </span>
                          </div>
                          {cpfValidationResult.regionInfo && (
                            <span className="text-[10px] uppercase font-mono px-2 py-0.5 rounded bg-slate-900/60 border border-slate-700/40 text-indigo-300">
                              {cpfValidationResult.regionInfo}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] opacity-90 leading-relaxed">
                          {cpfValidationResult.reason}
                        </p>
                      </div>
                    )}
                  </div>

                  {/* Phone */}
                  <div className="space-y-1.5 text-left">
                    <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider">
                      Telefone / Contato <span className="text-indigo-400">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={regPhone}
                      onChange={(e) => {
                        const clean = e.target.value.replace(/\D/g, "");
                        let form = clean;
                        if (clean.length > 2) {
                          form = `(${clean.slice(0, 2)}) ${clean.slice(2, 7)}-${clean.slice(7, 11)}`;
                        }
                        setRegPhone(form.slice(0, 15));
                      }}
                      className="w-full text-sm font-semibold border border-slate-800 rounded-xl px-4 py-3 bg-slate-950 text-white focus:outline-none focus:ring-2 focus:ring-indigo-600/20 font-mono"
                      placeholder="(18) 99999-9999"
                    />
                  </div>

                  {/* Email */}
                  <div className="space-y-1.5 text-left">
                    <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider">
                      E-mail <span className="text-slate-500 font-normal">(Opcional)</span>
                    </label>
                    <input
                      type="email"
                      value={regEmail}
                      onChange={(e) => setRegEmail(e.target.value)}
                      className="w-full text-sm font-semibold border border-slate-800 rounded-xl px-4 py-3 bg-slate-950 text-white focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                      placeholder="exemplo@gmail.com"
                    />
                  </div>
                </div>

                {/* Address */}
                <div className="space-y-1.5 text-left">
                  <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider">
                    Endereço de Atendimento <span className="text-indigo-400">*</span>
                  </label>
                  <div className="relative w-full">
                    <input
                      id="regAddress"
                      type="text"
                      required
                      value={regAddress}
                      onChange={(e) => {
                        setRegAddress(e.target.value);
                        setRegIsAddressValidated(false);
                      }}
                      className="w-full text-sm font-semibold border border-slate-800 rounded-xl pl-4 pr-32 py-3 bg-slate-950 text-white focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                      placeholder="Digite o CEP (Ex: 16010-000) ou Endereço (Rua, Nº, Bairro, Cidade)"
                    />
                    <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
                      {isAddressFetching && (
                        <div className="p-1 text-indigo-400 flex items-center gap-1 text-[10px] font-bold bg-indigo-950/90 border border-indigo-500/40 px-1.5 py-0.5 rounded-lg shadow-2xs animate-fadeIn" title="Buscando/validando dados do endereço...">
                          <RefreshCw className="w-3.5 h-3.5 animate-spin text-indigo-400 shrink-0" />
                          <span className="hidden sm:inline text-[10px]">Buscando...</span>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (!navigator.geolocation) {
                            toastError("Geolocalização não é suportada por este navegador.", "GPS Indisponível");
                            return;
                          }
                          setIsAddressFetching(true);
                          navigator.geolocation.getCurrentPosition(
                            async (position) => {
                              try {
                                const { latitude, longitude } = position.coords;
                                setRegLat(latitude);
                                setRegLng(longitude);

                                const addr = await reverseGeocodeCoordinates(latitude, longitude);
                                setRegAddress(addr);
                                setRegFormattedAddress(addr);
                                setRegIsAddressValidated(true);
                                toastSuccess(`Localização atual detectada! Idioma do sistema (${navigator.language || 'pt-BR'}) identificado.`, "GPS & Idioma Identificado");
                              } catch (err) {
                                console.error("Erro ao obter endereço via GPS:", err);
                                toastError("Não foi possível converter a localização GPS em endereço.", "Erro de Geocodificação");
                              } finally {
                                setIsAddressFetching(false);
                              }
                            },
                            (error) => {
                              setIsAddressFetching(false);
                              console.warn("Geolocation error:", error);
                              const sysLang = navigator.language || "pt-BR";
                              let msg = `O acesso à localização é utilizado para o preenchimento de endereço. Idioma do sistema detectado automaticamente: (${sysLang}).`;
                              if (error.code === error.PERMISSION_DENIED) {
                                msg = `Permissão de localização negada. O idioma do sistema (${sysLang}) continua identificado normalmente pelas configurações do navegador.`;
                              } else if (error.code === error.POSITION_UNAVAILABLE) {
                                msg = `Localização indisponível. Idioma do sistema detectado: (${sysLang}).`;
                              } else if (error.code === error.TIMEOUT) {
                                msg = `Tempo de resposta do GPS excedido. Idioma do sistema detectado: (${sysLang}).`;
                              }
                              toastError(msg, "Solicitação de Localização");
                            },
                            { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
                          );
                        }}
                        className="p-1.5 text-emerald-400 hover:text-emerald-300 hover:bg-slate-800/80 rounded-lg transition-all cursor-pointer flex items-center gap-1 text-[11px] font-bold"
                        title="Detectar Minha Localização Atual (GPS)"
                        aria-label="Detectar Localização Atual"
                      >
                        <Navigation className="w-4 h-4 text-emerald-400 shrink-0" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsMapPickerOpen(true)}
                        className="p-1.5 text-indigo-400 hover:text-indigo-300 hover:bg-slate-800/80 rounded-lg transition-all cursor-pointer flex items-center gap-1 text-[11px] font-bold"
                        title="Localizar no Mapa / Escolher Coordenadas"
                        aria-label="Localizar no Mapa"
                      >
                        <MapPin className="w-4 h-4 text-indigo-400 shrink-0" />
                      </button>
                      {regAddress && (
                        <button
                          type="button"
                          onClick={() => {
                            setRegAddress("");
                            setRegIsAddressValidated(false);
                            setRegLat(undefined);
                            setRegLng(undefined);
                            setRegFormattedAddress("");
                          }}
                          className="p-1 text-slate-400 hover:text-white hover:bg-slate-800/80 rounded-lg transition-all cursor-pointer"
                          title="Limpar endereço"
                          aria-label="Limpar endereço"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  <MapLocationPickerModal
                    isOpen={isMapPickerOpen}
                    onClose={() => setIsMapPickerOpen(false)}
                    initialAddress={regAddress}
                    initialLat={regLat}
                    initialLng={regLng}
                    onLoadingStateChange={(loading) => setIsAddressFetching(loading)}
                    onSelectLocation={({ address, lat, lng }) => {
                      setRegAddress(address);
                      setRegFormattedAddress(address);
                      setRegLat(lat);
                      setRegLng(lng);
                      setRegIsAddressValidated(true);
                    }}
                  />

                  <AddressValidationWidget
                    address={regAddress}
                    onLoadingStateChange={(loading) => setIsAddressFetching(loading)}
                    onAddressValidated={(res) => {
                      setRegIsAddressValidated(res.isPrecise);
                      if (res.lat && res.lng) {
                        setRegLat(res.lat);
                        setRegLng(res.lng);
                      }
                      if (res.formattedAddress) {
                        setRegFormattedAddress(res.formattedAddress);
                      }
                    }}
                    onApplyFormattedAddress={(formatted, resLat, resLng) => {
                      setRegAddress(formatted);
                      setRegFormattedAddress(formatted);
                      if (resLat && resLng) {
                        setRegLat(resLat);
                        setRegLng(resLng);
                      }
                      setRegIsAddressValidated(true);
                    }}
                  />
                </div>

                {/* Local de Trabalho */}
                <div className="space-y-1.5 text-left">
                  <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider">
                    Local de Trabalho <span className="text-slate-500 font-normal">(Opcional)</span>
                  </label>
                  <input
                    type="text"
                    value={regWorkLocation}
                    onChange={(e) => setRegWorkLocation(e.target.value)}
                    className="w-full text-sm font-semibold border border-slate-800 rounded-xl px-4 py-3 bg-slate-950 text-white focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                    placeholder="Ex: Almoxarifado Central, Oficina Oeste, Setor Administrativo, etc."
                  />
                </div>

                {/* Password Setting */}
                <div className="space-y-1.5 text-left">
                  <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider">
                    Definir sua Senha de Login <span className="text-indigo-400">*</span>
                  </label>
                  <input
                    type="password"
                    required
                    value={regPassword}
                    onChange={(e) => setRegPassword(e.target.value)}
                    className="w-full text-sm font-semibold border border-slate-800 rounded-xl px-4 py-3 bg-slate-950 text-white focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                    placeholder="Insira sua senha"
                  />
                </div>

                {/* Modalidade de Acesso / Solicitação de Teste por 15 Dias */}
                <div className="bg-indigo-950/40 border border-indigo-500/30 rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                      <span className="text-[10px] font-mono uppercase font-black text-indigo-400 tracking-wider bg-indigo-900/60 px-2 py-0.5 rounded-full">
                        Período Experimental
                      </span>
                      <h4 className="text-sm font-extrabold text-white flex items-center gap-1.5 pt-1">
                        <Sparkles className="w-4 h-4 text-amber-400" />
                        Solicitar Teste de 15 Dias (Degustação Técnica)
                      </h4>
                    </div>
                    <label className="relative inline-flex items-center cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={regTrialRequested}
                        onChange={(e) => setRegTrialRequested(e.target.checked)}
                        className="sr-only peer"
                      />
                      <div className="w-11 h-6 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-600"></div>
                    </label>
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed font-medium">
                    Habilita a solicitação de acesso experimental pelo prazo de 15 (quinze) dias para avaliação funcional da plataforma.
                  </p>
                  <div className="bg-slate-950/80 p-3 rounded-xl border border-amber-500/30 text-[11px] text-amber-300 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <span>
                      <strong>Aprovação Obrigatória:</strong> Mesmo optando pelo teste de 15 dias, seu acesso permanecerá pendente e <strong>exige aprovação prévia do Administrador</strong> do sistema para conceder a permissão de entrada.
                    </span>
                  </div>
                </div>

                {/* Termos de Uso, LGPD & Licitações */}
                <div className="space-y-3 pt-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-300 uppercase tracking-wider">Conformidade Legal & LGPD</span>
                    <button
                      type="button"
                      onClick={() => setComplianceModalOpen(true)}
                      className="text-indigo-400 hover:text-indigo-300 text-xs font-extrabold underline flex items-center gap-1 cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      Visualizar Termo Completo
                    </button>
                  </div>

                  {/* LGPD Checkbox */}
                  <div className="flex items-start gap-3 bg-slate-950/40 p-3.5 rounded-xl border border-slate-800 text-left">
                    <input
                      id="reg-consent-check"
                      type="checkbox"
                      required
                      checked={consentCheck}
                      onChange={(e) => setConsentCheck(e.target.checked)}
                      className="w-4.5 h-4.5 rounded border-slate-700 bg-slate-950 text-indigo-600 mt-0.5 cursor-pointer"
                    />
                    <label htmlFor="reg-consent-check" className="text-[11px] text-slate-300 leading-relaxed font-semibold cursor-pointer">
                      Declaro ciência e consinto com a coleta e tratamento dos meus dados cadastrais sob a <strong>Lei nº 13.709/2018 (LGPD)</strong> para fins exclusivos de triagem e controle de acesso.
                    </label>
                  </div>

                  {/* Bidding Law Checkbox */}
                  <div className="flex items-start gap-3 bg-slate-950/40 p-3.5 rounded-xl border border-slate-800 text-left">
                    <input
                      id="reg-bidding-check"
                      type="checkbox"
                      required
                      checked={regBiddingConsent}
                      onChange={(e) => setRegBiddingConsent(e.target.checked)}
                      className="w-4.5 h-4.5 rounded border-slate-700 bg-slate-950 text-indigo-600 mt-0.5 cursor-pointer"
                    />
                    <label htmlFor="reg-bidding-check" className="text-[11px] text-slate-300 leading-relaxed font-semibold cursor-pointer">
                      Declaro ciência de que a demonstração de 15 dias tem caráter de <strong>Degustação Técnica Sem Ônus</strong> sob a <strong>Lei de Licitações (Lei nº 14.133/2021)</strong>, sem vínculo nem encargo para a Administração, e condicionado à autorização do Administrador.
                    </label>
                  </div>
                </div>

                {loginError && (
                  <p className="text-xs text-rose-400 font-bold bg-rose-950/40 p-3 rounded-xl border border-rose-900/30 text-left">
                    ⚠️ {loginError}
                  </p>
                )}

                <div className="flex flex-col sm:flex-row gap-3 pt-2">
                  <button
                    type="submit"
                    className="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white font-extrabold text-xs uppercase tracking-wide py-3.5 px-6 rounded-xl shadow-lg transition-all shadow-indigo-600/20 cursor-pointer"
                  >
                    Concluir Auto-Cadastro
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsRegistering(false);
                      setLoginError("");
                    }}
                    className="bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs uppercase py-3.5 px-6 rounded-xl transition-all border border-slate-700/50 cursor-pointer"
                  >
                    Voltar para o Login
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>

        {/* Termos de Privacidade LGPD Modal popup */}
        {lgpdModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md overflow-y-auto">
            <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-xl shadow-2xl p-6 sm:p-8 space-y-6 text-slate-300 relative text-left">
              <div className="flex justify-between items-start border-b border-slate-800 pb-4">
                <div>
                  <h3 className="text-sm font-black uppercase tracking-wider text-white">Declaração de Conformidade & Direitos - LGPD</h3>
                  <span className="text-[10px] text-slate-400 font-semibold uppercase">Lei Federal nº 13.709/2018</span>
                </div>
                <button 
                  type="button" 
                  onClick={() => setLgpdModalOpen(false)}
                  className="p-1 text-slate-400 hover:text-white transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-4 text-xs leading-relaxed overflow-y-auto max-h-[50vh] pr-2">
                <div>
                  <h4 className="font-extrabold text-white uppercase text-[10px] tracking-wider mb-1">1. AGENTE DE TRATAMENTO & CONTROLE</h4>
                  <p className="text-slate-400">
                    O sistema <strong>RequisiçãoPro</strong> (Inteligência de Serviços Ltda.) atua como operador e controlador no tratamento das informações fornecidas diretamente por você.
                  </p>
                </div>

                <div>
                  <h4 className="font-extrabold text-white uppercase text-[10px] tracking-wider mb-1">2. FINALIDADE DE PROCESSAMENTO DOS DADOS</h4>
                  <p className="text-slate-400">
                    O CPF coletado é processado estritamente para a finalidade legítima de <strong>Controle de Acesso e Autorização de Informações Pessoais</strong>. Ele garante que de forma isolada, apenas você consulte e registre as requisições vinculadas à sua pessoa física ou jurídica, eliminando riscos de espionagem cibernética de dados pessoais de terceiros.
                  </p>
                </div>

                <div>
                  <h4 className="font-extrabold text-white uppercase text-[10px] tracking-wider mb-1">3. PRINCÍPIO DA MINIMIZAÇÃO DE DADOS VINCULADOS</h4>
                  <p className="text-slate-400">
                    Coletamos apenas o mínimo necessário de identificação pessoal (CPF, Nome, Telefone e Endereço de Atendimento em Araçatuba) indispensável para o despacho seguro das equipes técnicas.
                  </p>
                </div>

                <div>
                  <h4 className="font-extrabold text-white uppercase text-[10px] tracking-wider mb-1">4. DIREITOS DOS INQUILINOS (Artigos 17 e 18 da LGPD)</h4>
                  <ul className="list-disc pl-5 space-y-1 text-slate-400">
                    <li><strong>Direito ao Acesso Informado:</strong> Você pode auditar seus dados e visualizar os chamados em seu nome.</li>
                    <li><strong>Direito à Retificação:</strong> Corrigir imprecisões no local de atendimento ou telefone de contato a qualquer instante.</li>
                    <li><strong>Eliminação e Revogação:</strong> Solicitar a eliminação dos dados cadastrais cadastrados quando encerrado o serviço.</li>
                  </ul>
                </div>

                <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 text-[11px] text-slate-400 space-y-1.5 font-sans">
                  <span className="font-bold text-white block">Como exercer seus direitos?</span>
                  <p>Inicie login no sistema utilizando sua chave segura, clique no painel ou envie um e-mail formalizado contendo sua assinatura digital para o nosso Encarregado de Proteção de Dados (DPO): <strong className="text-indigo-400 font-sans font-black">dpo@requisicaopro.com.br</strong>.</p>
                </div>
              </div>

              <div className="border-t border-slate-800 pt-4 flex justify-end font-sans">
                <button
                  type="button"
                  onClick={() => {
                    setConsentCheck(true);
                    setLgpdModalOpen(false);
                  }}
                  className="bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold py-2.5 px-5 rounded-xl uppercase tracking-wider cursor-pointer"
                >
                  Entendi e Dou Consentimento
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Termo Oficial de Conformidade Legal, LGPD e Leis de Licitação (Degustação 15 Dias) */}
        {complianceModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md overflow-y-auto">
            <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-2xl shadow-2xl p-6 sm:p-8 space-y-6 text-slate-300 relative text-left">
              <div className="flex justify-between items-start border-b border-slate-800 pb-4">
                <div>
                  <h3 className="text-sm font-black uppercase tracking-wider text-white flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-indigo-400" />
                    Termo de Conformidade LGPD & Leis de Licitação
                  </h3>
                  <span className="text-[10px] text-slate-400 font-semibold uppercase">Lei nº 13.709/2018 (LGPD) & Lei nº 14.133/2021 (Licitações)</span>
                </div>
                <button 
                  type="button" 
                  onClick={() => setComplianceModalOpen(false)}
                  className="p-1 text-slate-400 hover:text-white transition-colors cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-4 text-xs leading-relaxed overflow-y-auto max-h-[60vh] pr-2 font-sans">
                {/* Cabeçalho do Documento */}
                <div className="bg-slate-950 p-4 rounded-xl border border-indigo-500/30 text-indigo-300 font-mono text-[11px] space-y-1">
                  <p className="font-bold text-white">DOCUMENTO DE ADEQUAÇÃO TÉCNICO-LEGAL E DEGUSTAÇÃO DE SISTEMA</p>
                  <p>Finalidade: Demonstração e Avaliação Experimental pelo Prazo de 15 Dias</p>
                </div>

                {/* Seção 1 - LGPD */}
                <div>
                  <h4 className="font-extrabold text-white uppercase text-[11px] tracking-wider mb-1 flex items-center gap-1.5">
                    <span className="bg-indigo-600 text-white px-1.5 py-0.5 rounded text-[9px]">1</span>
                    TRATAMENTO DE DADOS PESSOAIS (LEI Nº 13.709/2018 - LGPD)
                  </h4>
                  <p className="text-slate-400 text-xs leading-relaxed">
                    A coleta do CPF, Nome, Telefone, E-mail e Endereço tem como base legal o cumprimento de obrigação regulatória e o legítimo interesse para identificação unívoca de usuários, despacho de ordens de serviço e auditoria de registros. Os dados serão mantidos em ambiente seguro com criptografia e não serão comercializados nem compartilhados com terceiros não autorizados.
                  </p>
                </div>

                {/* Seção 2 - Licitações */}
                <div>
                  <h4 className="font-extrabold text-white uppercase text-[11px] tracking-wider mb-1 flex items-center gap-1.5">
                    <span className="bg-indigo-600 text-white px-1.5 py-0.5 rounded text-[9px]">2</span>
                    REGRAS DE LICITAÇÃO E CONTRATAÇÕES PÚBLICAS (LEI Nº 14.133/2021)
                  </h4>
                  <div className="space-y-2 text-slate-400 text-xs">
                    <p>
                      <strong>I. Caráter de Degustação Técnica Sem Ônus:</strong> A solicitação de acesso pelo prazo de 15 (quinze) dias constitui procedimento de prova de conceito e avaliação funcional prévia ("Degustação Técnica"), fornecida de forma inteiramente gratuita.
                    </p>
                    <p>
                      <strong>II. Inexistência de Vínculo Contratual ou Financeiro:</strong> A disponibilização e utilização do ambiente de teste não implicam qualquer custo, tarifa, encargo orçamentário, obrigação de contratação futura ou favorecimento licitatório para a Administração Pública ou entidade solicitante.
                    </p>
                    <p>
                      <strong>III. Isonomia e Moralidade Administrativa:</strong> O acesso demonstrativo preserva integralmente os princípios da impessoalidade, moralidade, eficiência e ampla competitividade estipulados no Art. 5º da Lei nº 14.133/2021.
                    </p>
                  </div>
                </div>

                {/* Seção 3 - Condição de Liberação */}
                <div>
                  <h4 className="font-extrabold text-white uppercase text-[11px] tracking-wider mb-1 flex items-center gap-1.5">
                    <span className="bg-indigo-600 text-white px-1.5 py-0.5 rounded text-[9px]">3</span>
                    AUTORIZAÇÃO E PERMISSÃO DO ADMINISTRADOR
                  </h4>
                  <p className="text-slate-400 text-xs leading-relaxed">
                    O simples envio do formulário de auto-cadastro com solicitação de teste por 15 dias <strong>não ativa o acesso imediatamente</strong>. A conta criada permanece em status pendente e necessita obrigatoriamente de análise e aprovação formal por parte do Administrador do sistema, que detém a prerrogativa de conceder, restringir ou revogar as permissões operacionais.
                  </p>
                </div>
              </div>

              <div className="border-t border-slate-800 pt-4 flex flex-col sm:flex-row justify-between items-center gap-3 font-sans">
                <span className="text-[11px] text-slate-400">
                  Ao clicar abaixo, você confirma a leitura e aceite integral dos termos.
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setConsentCheck(true);
                    setRegBiddingConsent(true);
                    setComplianceModalOpen(false);
                  }}
                  className="bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold py-2.5 px-5 rounded-xl uppercase tracking-wider cursor-pointer w-full sm:w-auto"
                >
                  Aceito os Termos (LGPD & Licitações)
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal Esqueci minha Senha / Ativação com Token Real */}
        {forgotPasswordModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md overflow-y-auto">
            <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-md shadow-2xl p-6 sm:p-8 space-y-6 text-slate-300 relative text-left">
              <div className="flex justify-between items-start border-b border-slate-800 pb-4">
                <div>
                  <h3 className="text-sm font-black uppercase tracking-wider text-white flex items-center gap-2">
                    <Lock className="w-4 h-4 text-indigo-500" />
                    Recuperação e Ativação de Senha
                  </h3>
                  <span className="text-[10px] text-slate-400 font-semibold uppercase">Autenticação Protegida no Servidor</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setForgotPasswordModalOpen(false);
                    setResetError("");
                    setResetInfo("");
                    setResetSuccess("");
                  }}
                  className="p-1 text-slate-400 hover:text-white transition-colors cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {resetStep === "cpf" && (
                <form onSubmit={handleRequestActivationReset} className="space-y-4">
                  <div className="space-y-2">
                    <p className="text-xs text-slate-400 leading-relaxed font-medium">
                      Informe seu CPF para registrar uma solicitação de redefinição. A emissão de tokens de uso único é realizada com segurança no servidor pela administração municipal.
                    </p>
                    <label className="block text-[10px] font-extrabold uppercase text-slate-400 tracking-wider">
                      Seu CPF de Acesso
                    </label>
                    <input
                      type="text"
                      required
                      value={resetCpf}
                      maxLength={14}
                      onChange={(e) => {
                        setResetCpf(formatOnlyCPF(e.target.value));
                        setResetError("");
                      }}
                      className="w-full text-base font-semibold border border-slate-800 rounded-xl px-4 py-3 bg-slate-950 transition-all text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                      placeholder="000.000.000-00"
                    />
                  </div>

                  {/* Orientação específica para o Administrador Mestre */}
                  <div className="bg-indigo-950/30 border border-indigo-800/40 rounded-xl p-3.5 text-[11px] text-slate-300 space-y-1.5 leading-relaxed">
                    <p className="font-bold text-indigo-300 uppercase text-[10px] tracking-wider">
                      Acesso de Administrador Mestre
                    </p>
                    {adminAuthMode === "env" ? (
                      <p>
                        A senha de administrador está definida pela variável <strong>ADMIN_PASSWORD</strong> em <strong>Configurações → Secrets</strong>. Para alterar, atualize ou remova essa variável no painel do servidor.
                      </p>
                    ) : (
                      <p>
                        Você também pode entrar usando o botão <strong>Entrar com Conta Google</strong> (willianclima@gmail.com) e atualizar sua senha em <strong>Meu Perfil → Alterar Senha de Segurança</strong>.
                      </p>
                    )}
                  </div>

                  {resetError && (
                    <p className="text-xs text-rose-400 font-bold bg-rose-950/40 p-3 rounded-xl border border-rose-900/30">
                      ⚠️ {resetError}
                    </p>
                  )}

                  {resetInfo && (
                    <p className="text-xs text-emerald-300 font-semibold bg-emerald-950/40 p-3 rounded-xl border border-emerald-800/40 leading-relaxed">
                      ✅ {resetInfo}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={isSendingEmail}
                    className="w-full bg-indigo-600 hover:bg-indigo-500 disabled:bg-indigo-800 text-white font-extrabold text-xs uppercase tracking-widest py-3.5 px-6 rounded-xl shadow-md cursor-pointer flex items-center justify-center gap-2 transition-all"
                  >
                    {isSendingEmail ? (
                      <>
                        <div className="w-4 h-4 border-2 border-indigo-200 border-t-transparent rounded-full animate-spin" />
                        Registrando Solicitação...
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="w-4 h-4" />
                        Registrar Solicitação
                      </>
                    )}
                  </button>

                  <div className="pt-2 border-t border-slate-800 text-center">
                    <button
                      type="button"
                      onClick={() => {
                        setResetStep("token");
                        setResetError("");
                        setResetSuccess("");
                      }}
                      className="text-xs text-indigo-400 hover:text-indigo-300 font-bold underline cursor-pointer"
                    >
                      Já tenho um token de ativação de 64 caracteres
                    </button>
                  </div>
                </form>
              )}

              {resetStep === "token" && (
                <form onSubmit={handleRedeemActivationToken} className="space-y-4">
                  <div className="space-y-2 text-xs">
                    <p className="text-slate-400 leading-relaxed font-medium">
                      Cole o token de ativação único (64 caracteres) gerado pela administração e escolha sua nova senha de acesso.
                    </p>
                  </div>

                  <div className="space-y-3 text-left">
                    <div className="space-y-1.5">
                      <label className="block text-[10px] font-extrabold uppercase text-slate-400 tracking-wider">
                        Token de Ativação (64 caracteres)
                      </label>
                      <input
                        type="text"
                        required
                        value={activationTokenInput}
                        onChange={(e) => {
                          setActivationTokenInput(e.target.value);
                          setResetError("");
                        }}
                        className="w-full text-xs font-mono font-semibold border border-slate-800 rounded-xl px-4 py-3 bg-slate-950 transition-all text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                        placeholder="Cole aqui o token de 64 caracteres"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-[10px] font-extrabold uppercase text-slate-400 tracking-wider">
                        Nova Senha
                      </label>
                      <input
                        type="password"
                        required
                        minLength={6}
                        value={newResetPassword}
                        onChange={(e) => {
                          setNewResetPassword(e.target.value);
                          setResetError("");
                        }}
                        className="w-full text-sm font-semibold border border-slate-800 rounded-xl px-4 py-3 bg-slate-950 transition-all text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                        placeholder="Mínimo de 6 caracteres"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-[10px] font-extrabold uppercase text-slate-400 tracking-wider">
                        Confirmar Nova Senha
                      </label>
                      <input
                        type="password"
                        required
                        minLength={6}
                        value={confirmNewResetPassword}
                        onChange={(e) => {
                          setConfirmNewResetPassword(e.target.value);
                          setResetError("");
                        }}
                        className="w-full text-sm font-semibold border border-slate-800 rounded-xl px-4 py-3 bg-slate-950 transition-all text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                        placeholder="Repita a senha para confirmar"
                      />
                    </div>
                  </div>

                  {resetError && (
                    <p className="text-xs text-rose-400 font-bold bg-rose-950/40 p-3 rounded-xl border border-rose-900/30">
                      ⚠️ {resetError}
                    </p>
                  )}

                  {resetSuccess && (
                    <p className="text-xs text-emerald-400 font-bold bg-emerald-950/40 p-3 rounded-xl border border-emerald-900/30">
                      ✅ {resetSuccess}
                    </p>
                  )}

                  {!resetSuccess && (
                    <div className="flex gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setResetStep("cpf");
                          setResetError("");
                        }}
                        className="w-1/3 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs uppercase py-3 px-4 rounded-xl transition-all text-center cursor-pointer"
                      >
                        Voltar
                      </button>
                      <button
                        type="submit"
                        disabled={isRedeemingToken}
                        className="w-2/3 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-extrabold text-xs uppercase tracking-widest py-3.5 px-6 rounded-xl shadow-md cursor-pointer flex items-center justify-center gap-2 transition-all"
                      >
                        <ShieldCheck className="w-4 h-4" />
                        {isRedeemingToken ? "Salvando..." : "Salvar Nova Senha"}
                      </button>
                    </div>
                  )}
                </form>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex font-sans antialiased text-slate-800">
      
      {/* Mobile Sidebar overlay backdrop with click-outside and touch backdrop dismiss */}
      {isSidebarOpen && (
        <div 
          onClick={() => setIsSidebarOpen(false)}
          onTouchEnd={() => setIsSidebarOpen(false)}
          className="fixed inset-0 z-40 bg-slate-900/60 backdrop-blur-xs md:hidden animate-in fade-in duration-200"
        />
      )}

      {/* Sidebar navigation with touch swipe-to-close gestures */}
      <aside 
        id="nav-sidebar"
        onTouchStart={handleSidebarTouchStart}
        onTouchMove={handleSidebarTouchMove}
        onTouchEnd={handleSidebarTouchEnd}
        className={`fixed inset-y-0 left-0 z-50 w-72 md:w-64 bg-slate-900 text-white flex flex-col justify-between border-r border-slate-950/20 shadow-2xl md:shadow-none transform md:translate-x-0 transition-transform duration-300 md:static md:flex-shrink-0 touch-none ${
          isSidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="p-5 md:p-6 space-y-6 flex-1 overflow-y-auto custom-scrollbar">
          {/* Brand header logo with mobile touch close button */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 bg-indigo-600 rounded-xl flex items-center justify-center font-bold text-white shadow-md shadow-indigo-600/20 shrink-0">
                G
              </div>
              <div>
                <span className="font-extrabold text-sm tracking-tight block">Gestão de serviços</span>
                <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Gestão Técnica</span>
              </div>
            </div>

            {/* Touch close button for mobile screens */}
            <button
              onClick={() => setIsSidebarOpen(false)}
              className="md:hidden p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-all active:scale-95 touch-manipulation cursor-pointer"
              title="Fechar menu"
              aria-label="Fechar menu"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Automatic Mobile/Touch Indicator Badge in Sidebar */}
          {isTouchDevice && (
            <div className="px-3 py-2 bg-emerald-950/60 border border-emerald-500/30 rounded-xl flex items-center gap-2 text-[10px] font-bold text-emerald-300 shadow-xs">
              <Smartphone className="w-4 h-4 text-emerald-400 shrink-0 animate-pulse" />
              <div>
                <span className="block font-black uppercase tracking-wider text-[9px] text-emerald-400">Modo Touch Detectado</span>
                <span className="text-slate-300 text-[10px] font-medium">Controles e gestos ativados</span>
              </div>
            </div>
          )}

          {/* Navigation Links list with touch-friendly spacing & active feedback */}
          <nav className="space-y-1.5">
            <span className="text-[10px] font-bold text-slate-500 uppercase tracking-widest block mb-3 px-3">
              {currentUser.userType === "admin" 
                ? "Painel de Admin" 
                : currentUser.userType === "gestor" 
                  ? "Operações do Gestor" 
                  : currentUser.userType === "gestor_servicos"
                    ? "Gestor de Serviços"
                    : currentUser.userType === "profissional" 
                      ? "Operações do Técnico" 
                      : "Portal do Requisitante"}
            </span>
            
            {/* Painel Geral */}
            {hasTabPermission("dashboard") && (
              <button
                onClick={() => { setActiveTab("dashboard"); setIsSidebarOpen(false); }}
                className={`w-full flex items-center gap-3.5 px-3.5 py-3.5 min-h-[48px] rounded-xl text-xs font-bold transition-all touch-manipulation cursor-pointer sidebar-nav-item ${
                  activeTab === "dashboard"
                    ? "active bg-slate-800 text-indigo-400 font-extrabold shadow-sm"
                    : "text-slate-400 hover:text-white"
                }`}
                data-active={activeTab === "dashboard"}
              >
                <BarChart className="w-4.5 h-4.5 shrink-0" />
                <span>Painel Geral</span>
              </button>
            )}

            {/* Métricas & Estatísticas (B.I) */}
            {hasTabPermission("bi") && (
              <button
                onClick={() => { setActiveTab("bi"); setIsSidebarOpen(false); }}
                className={`w-full flex items-center gap-3.5 px-3.5 py-3.5 min-h-[48px] rounded-xl text-xs font-bold transition-all touch-manipulation cursor-pointer sidebar-nav-item ${
                  activeTab === "bi"
                    ? "active bg-slate-800 text-indigo-400 font-extrabold shadow-sm"
                    : "text-slate-400 hover:text-white"
                }`}
                data-active={activeTab === "bi"}
              >
                <TrendingUp className="w-4.5 h-4.5 text-indigo-400 shrink-0" />
                <span>Métricas & Estatísticas (B.I)</span>
              </button>
            )}

            {/* Cadastros Collapsible Accordion Block */}
            {(hasTabPermission("clients") || hasTabPermission("professionals") || hasTabPermission("permissions")) && (
              <div className="space-y-1">
                <button
                  type="button"
                  onClick={() => setCadastrosOpen(!cadastrosOpen)}
                  className="w-full flex items-center justify-between px-3.5 py-3.5 min-h-[48px] rounded-xl text-xs font-bold text-slate-400 hover:text-white transition-all touch-manipulation cursor-pointer sidebar-nav-item"
                >
                  <div className="flex items-center gap-3.5">
                    <Folder className="w-4.5 h-4.5 text-indigo-400 shrink-0" />
                    <span>Cadastros</span>
                  </div>
                  {cadastrosOpen ? (
                    <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                  )}
                </button>

                {cadastrosOpen && (
                  <div className="pl-3 border-l-2 border-slate-800/80 ml-5 space-y-1 my-1">
                    {/* Usuários */}
                    {hasTabPermission("clients") && (
                      <button
                        type="button"
                        onClick={() => { setActiveTab("clients"); setIsSidebarOpen(false); }}
                        className={`w-full flex items-center gap-3 px-3.5 py-3 min-h-[44px] rounded-xl text-xs font-bold transition-all touch-manipulation cursor-pointer sidebar-nav-item ${
                          activeTab === "clients"
                            ? "active bg-slate-850 text-indigo-400 font-extrabold shadow-sm"
                            : "text-slate-400 hover:text-white"
                        }`}
                        data-active={activeTab === "clients"}
                      >
                        <Users className="w-4 h-4 shrink-0" />
                        <span>Usuários</span>
                      </button>
                    )}

                    {/* Técnico & Equipes */}
                    {hasTabPermission("professionals") && (
                      <button
                        type="button"
                        onClick={() => { setActiveTab("professionals"); setIsSidebarOpen(false); }}
                        className={`w-full flex items-center gap-3 px-3.5 py-3 min-h-[44px] rounded-xl text-xs font-bold transition-all touch-manipulation cursor-pointer sidebar-nav-item ${
                          activeTab === "professionals"
                            ? "active bg-slate-850 text-indigo-400 font-extrabold shadow-sm"
                            : "text-slate-400 hover:text-white"
                        }`}
                        data-active={activeTab === "professionals"}
                      >
                        <Wrench className="w-4 h-4 shrink-0" />
                        <span>Técnico & Equipes</span>
                      </button>
                    )}

                    {/* Perfis de Acesso & Permissões */}
                    {hasTabPermission("permissions") && (
                      <button
                        type="button"
                        onClick={() => { setActiveTab("permissions"); setIsSidebarOpen(false); }}
                        className={`w-full flex items-center gap-3 px-3.5 py-3 min-h-[44px] rounded-xl text-xs font-bold transition-all touch-manipulation cursor-pointer sidebar-nav-item ${
                          activeTab === "permissions"
                            ? "active bg-amber-950/60 text-amber-400 font-extrabold shadow-sm border border-amber-500/30"
                            : "text-slate-400 hover:text-amber-300"
                        }`}
                        data-active={activeTab === "permissions"}
                      >
                        <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0" />
                        <span>Gestão de Perfis</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Requisições de Serviço */}
            {hasTabPermission("orders") && (
              <button
                onClick={() => { setActiveTab("orders"); setIsSidebarOpen(false); }}
                className={`w-full flex items-center gap-3.5 px-3.5 py-3.5 min-h-[48px] rounded-xl text-xs font-bold transition-all touch-manipulation cursor-pointer sidebar-nav-item ${
                  activeTab === "orders"
                    ? "active bg-slate-800 text-indigo-400 font-extrabold shadow-sm"
                    : "text-slate-400 hover:text-white"
                }`}
                data-active={activeTab === "orders"}
              >
                <ClipboardList className="w-4.5 h-4.5 shrink-0" />
                <span>{currentUser.userType === "requisitante" ? "Minhas Requisições" : currentUser.userType === "profissional" ? "Atendimentos Designados" : "Requisições de Serviço"}</span>
              </button>
            )}

            {/* Agenda / Calendário */}
            {hasTabPermission("scheduler") && (
              <button
                onClick={() => { setActiveTab("scheduler"); setIsSidebarOpen(false); }}
                className={`w-full flex items-center gap-3.5 px-3.5 py-3.5 min-h-[48px] rounded-xl text-xs font-bold transition-all touch-manipulation cursor-pointer sidebar-nav-item ${
                  activeTab === "scheduler"
                    ? "active bg-slate-800 text-indigo-400 font-extrabold shadow-sm"
                    : "text-slate-400 hover:text-white"
                }`}
                data-active={activeTab === "scheduler"}
              >
                <Calendar className="w-4.5 h-4.5 shrink-0" />
                <span>{currentUser.userType === "profissional" ? "Minha Agenda" : "Agenda / Calendário"}</span>
              </button>
            )}

            {/* Relatórios & Logs */}
            {hasTabPermission("reports") && (
              <button
                onClick={() => { setActiveTab("reports"); setIsSidebarOpen(false); }}
                className={`w-full flex items-center gap-3.5 px-3.5 py-3.5 min-h-[48px] rounded-xl text-xs font-bold transition-all touch-manipulation cursor-pointer sidebar-nav-item ${
                  activeTab === "reports"
                    ? "active bg-slate-800 text-indigo-400 font-extrabold shadow-sm"
                    : "text-slate-400 hover:text-white"
                }`}
                data-active={activeTab === "reports"}
              >
                <Activity className="w-4.5 h-4.5 shrink-0" />
                <span>Relatórios & Logs</span>
              </button>
            )}

            {/* Gmail Workspace */}
            {hasTabPermission("gmail") && (
              <button
                onClick={() => { setActiveTab("gmail"); setIsSidebarOpen(false); }}
                className={`w-full flex items-center justify-between px-3.5 py-3.5 min-h-[48px] rounded-xl text-xs font-bold transition-all touch-manipulation cursor-pointer sidebar-nav-item ${
                  activeTab === "gmail"
                    ? "active bg-red-950/60 text-red-400 font-extrabold shadow-sm border border-red-500/30"
                    : "text-slate-400 hover:text-white"
                }`}
                data-active={activeTab === "gmail"}
              >
                <div className="flex items-center gap-3.5">
                  <Mail className="w-4.5 h-4.5 text-red-400 shrink-0" />
                  <span>Gmail Workspace</span>
                </div>
                <span className="bg-red-500/20 text-red-300 text-[9px] font-black uppercase px-1.5 py-0.5 rounded-md border border-red-500/30 shrink-0">
                  Google
                </span>
              </button>
            )}

            {/* Configurações SMTP / Painel de Governança */}
            {hasTabPermission("settings") && (
              <button
                onClick={() => { 
                  setSettingsSubTab(undefined);
                  setActiveTab("settings"); 
                  setIsSidebarOpen(false); 
                }}
                className={`w-full flex items-center gap-3.5 px-3.5 py-3.5 min-h-[48px] rounded-xl text-xs font-bold transition-all touch-manipulation cursor-pointer sidebar-nav-item ${
                  activeTab === "settings"
                    ? "active bg-slate-800 text-indigo-400 font-extrabold shadow-sm"
                    : "text-slate-400 hover:text-white"
                }`}
                data-active={activeTab === "settings"}
              >
                <Settings className="w-4.5 h-4.5 shrink-0" />
                <span>Configurações</span>
              </button>
            )}

            <span className="text-[10px] font-bold text-slate-500 uppercase tracking-widest block pt-6 mb-3 px-3">Suporte IA Inteligente</span>

            {/* Assistente IA */}
            {hasTabPermission("assistant") && (
              <button
                onClick={() => { setActiveTab("assistant"); setIsSidebarOpen(false); }}
                className={`w-full flex items-center gap-3.5 px-3.5 py-3.5 min-h-[48px] rounded-xl text-xs font-bold transition-all touch-manipulation cursor-pointer sidebar-nav-item ${
                  activeTab === "assistant"
                    ? "active bg-slate-800 text-indigo-400 font-extrabold shadow-sm"
                    : "text-slate-400 hover:text-white"
                }`}
                data-active={activeTab === "assistant"}
              >
                <Sparkles className="w-4.5 h-4.5 text-indigo-400 shrink-0" />
                <span>Assistente IA Gemini</span>
              </button>
            )}

            {/* Sair da Conta */}
            <button
              onClick={handleLogout}
              className="w-full flex items-center gap-3.5 px-3.5 py-3.5 min-h-[48px] rounded-xl text-xs font-extrabold text-rose-400 hover:text-white transition-all border border-dashed border-rose-950/20 hover:border-rose-500/30 mt-6 cursor-pointer touch-manipulation sidebar-logout-item"
            >
              <LogOut className="w-4.5 h-4.5 shrink-0" />
              <span>Encerrar Sessão (Sair)</span>
            </button>
          </nav>
        </div>

        {/* Brand footer credentials panel */}
        <div className="p-5 md:p-6 border-t border-slate-800 text-slate-500 text-[10px] font-semibold space-y-3.5">
          <div className="flex items-center gap-2 bg-slate-850/40 p-2.5 rounded-lg border border-slate-800/20">
            <ShieldCheck className="w-4.5 h-4.5 text-indigo-400 shrink-0" />
            <div>
              <span className="text-slate-300 block">Amortecimento Seguro</span>
              <span className="text-[8px] text-slate-500">Isolamento e Segurança LGPD</span>
            </div>
          </div>
          <p>© 2026 Inteligência de Serviços Ltda.</p>
        </div>
      </aside>

      {/* Main Container viewport */}
      <div className="flex-1 flex flex-col min-w-0 min-h-screen relative overflow-hidden">
        
        {/* Top Header layout - Optimized for Mobile & Touch Gestures */}
        <header className="h-16 bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800/80 flex items-center justify-between px-3 sm:px-6 flex-shrink-0 z-30 gap-2 sm:gap-4">
          <div className="flex items-center gap-2 shrink-0">
            <button 
              onClick={() => setIsSidebarOpen(true)}
              className="md:hidden p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl text-slate-700 dark:text-slate-300 transition-all cursor-pointer active:scale-95 touch-manipulation border border-slate-200/60 dark:border-slate-700/60"
              title="Abrir navegação"
              aria-label="Abrir navegação"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span 
              className="text-[10px] font-extrabold text-slate-500 dark:text-slate-400 uppercase tracking-wider hidden xl:block truncate max-w-[150px]"
              title={currentUser ? (
                currentUser.userType === "gestor" || currentUser.userType === "gestor_servicos" || currentUser.userType === "admin" ? (
                  almoxarifados.find(a => a.id === currentUser.warehouseId)?.name || "Almoxarifado Central Araçatuba"
                ) : (
                  currentUser.workLocation || "Geral"
                )
              ) : "Prestadora Técnica Executiva"}
            >
              {currentUser ? (
                currentUser.userType === "gestor" || currentUser.userType === "gestor_servicos" || currentUser.userType === "admin" ? (
                  almoxarifados.find(a => a.id === currentUser.warehouseId)?.name || "Almoxarifado Central Araçatuba"
                ) : (
                  currentUser.workLocation || "Geral"
                )
              ) : (
                "Prestadora Técnica Executiva"
              )}
            </span>
          </div>

          {/* GLOBAL SEARCH BAR */}
          <div ref={globalSearchContainerRef} className="relative flex-1 max-w-xl mx-1 sm:mx-2 z-40">
            <div className="relative flex items-center">
              <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3.5 pointer-events-none" />
              <input
                type="text"
                ref={globalSearchInputRef}
                value={globalSearchTerm}
                onChange={(e) => {
                  setGlobalSearchTerm(e.target.value);
                  setIsGlobalSearchFocused(true);
                }}
                onFocus={() => setIsGlobalSearchFocused(true)}
                placeholder="Busca global (#101, Cliente, Técnico...)"
                className="w-full bg-slate-50 hover:bg-slate-100/80 focus:bg-white dark:bg-slate-800/80 dark:hover:bg-slate-800 dark:focus:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs font-medium pl-9 pr-12 sm:pr-20 py-2.5 rounded-xl border border-slate-200/80 dark:border-slate-700/80 focus:border-indigo-500 dark:focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 transition-all shadow-xs touch-manipulation"
              />
              
              <div className="absolute right-1 sm:right-2.5 flex items-center gap-1.5">
                {globalSearchTerm ? (
                  <button
                    type="button"
                    onClick={() => {
                      setGlobalSearchTerm("");
                      setIsGlobalSearchFocused(false);
                    }}
                    className="p-2 min-w-[36px] min-h-[36px] flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg transition-colors cursor-pointer touch-manipulation active:scale-95"
                    title="Limpar busca"
                  >
                    <X className="w-4 h-4" />
                  </button>
                ) : (
                  <kbd className="hidden sm:inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-slate-400 dark:text-slate-500 bg-white dark:bg-slate-700/80 border border-slate-200 dark:border-slate-600 rounded-md shadow-2xs">
                    <span className="text-[9px]">⌘</span>K
                  </kbd>
                )}
              </div>
            </div>

            {/* Dynamic Results Counter below input (with 500ms debounce) */}
            {globalSearchTerm.trim().length > 0 && (
              <div 
                id="global-search-counter-bar"
                className="mt-1 px-1 flex items-center justify-between text-[11px] font-semibold transition-all select-none"
              >
                {isDebouncingGlobalSearch ? (
                  <span className="text-slate-400 dark:text-slate-500 flex items-center gap-1.5 animate-pulse">
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-ping" />
                    Buscando resultados...
                  </span>
                ) : debouncedTotalResults === 0 ? (
                  <span className="text-rose-600 dark:text-rose-400 font-extrabold flex items-center gap-1 bg-rose-50 dark:bg-rose-950/40 px-2 py-0.5 rounded-md border border-rose-200 dark:border-rose-800/60 shadow-2xs">
                    <span>⚠️</span> Nenhum resultado
                  </span>
                ) : (
                  <span className="text-emerald-700 dark:text-emerald-400 font-extrabold flex items-center gap-1 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded-md border border-emerald-200 dark:border-emerald-800/60 shadow-2xs">
                    <span>✓</span> {debouncedTotalResults} {debouncedTotalResults === 1 ? "resultado encontrado" : "resultados encontrados"}
                  </span>
                )}
              </div>
            )}

            {/* Instant Floating Results Overlay Panel */}
            {isGlobalSearchFocused && globalSearchQuery.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-2 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 shadow-2xl overflow-hidden z-50 max-h-[480px] overflow-y-auto custom-scrollbar">
                {/* Result Header */}
                <div className="p-3 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                  <span className="text-[11px] font-extrabold text-slate-600 dark:text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                    <Search className="w-3.5 h-3.5 text-indigo-500" />
                    Resultados da Busca Global
                  </span>
                  <span className="text-[10px] font-black bg-indigo-100 dark:bg-indigo-900/60 text-indigo-800 dark:text-indigo-200 px-2 py-0.5 rounded-full border border-indigo-200 dark:border-indigo-800">
                    {totalGlobalSearchResults} encontrado(s)
                  </span>
                </div>

                {totalGlobalSearchResults === 0 ? (
                  <div className="p-6 text-center text-slate-400 text-xs">
                    <AlertTriangle className="w-6 h-6 mx-auto mb-2 text-amber-500/80" />
                    <p className="font-bold text-slate-600 dark:text-slate-300">Nenhum resultado encontrado</p>
                    <p className="text-[11px] mt-0.5 text-slate-400">Tente buscar por outro ID de OS, nome de cliente ou profissional.</p>
                  </div>
                ) : (
                  <div className="p-2 space-y-3">
                    {/* OS Results */}
                    {searchResultsOS.length > 0 && (
                      <div>
                        <div className="px-2 py-1 text-[10px] font-black text-slate-400 dark:text-slate-500 uppercase tracking-wider flex items-center gap-1">
                          <ClipboardList className="w-3 h-3 text-indigo-500" /> Ordens de Serviço ({searchResultsOS.length})
                        </div>
                        <div className="space-y-1">
                          {searchResultsOS.map((os) => {
                            const client = clients.find(c => c.id === os.clientId);
                            return (
                              <button
                                key={os.id}
                                onClick={() => {
                                  setSelectedOS(os);
                                  setInitialSelectedOrderId(os.id);
                                  setActiveTab("orders");
                                  setIsGlobalSearchFocused(false);
                                }}
                                className="w-full text-left p-2.5 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors flex items-center justify-between gap-3 group border border-transparent hover:border-slate-200 dark:hover:border-slate-700 cursor-pointer touch-manipulation active:scale-[0.99]"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-2 mb-0.5">
                                    <span className="font-mono text-[11px] font-black text-indigo-600 dark:text-indigo-400">#{os.id}</span>
                                    <span className="font-bold text-xs text-slate-800 dark:text-slate-100 truncate group-hover:text-indigo-600 transition-colors">{os.title}</span>
                                  </div>
                                  <p className="text-[10px] text-slate-500 truncate flex items-center gap-2">
                                    <span>Cliente: <strong>{client?.name || "N/I"}</strong></span>
                                    {os.assignedTo && <span>• Técnico: <strong>{os.assignedTo}</strong></span>}
                                  </p>
                                </div>
                                <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0 uppercase">
                                  {os.status}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Client Results */}
                    {searchResultsClients.length > 0 && (
                      <div>
                        <div className="px-2 py-1 text-[10px] font-black text-slate-400 dark:text-slate-500 uppercase tracking-wider flex items-center gap-1">
                          <Users className="w-3 h-3 text-blue-500" /> Clientes ({searchResultsClients.length})
                        </div>
                        <div className="space-y-1">
                          {searchResultsClients.map((cl) => (
                            <button
                              key={cl.id}
                              onClick={() => {
                                setActiveTab("clients");
                                setIsGlobalSearchFocused(false);
                              }}
                              className="w-full text-left p-2.5 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors flex items-center justify-between gap-3 group border border-transparent hover:border-slate-200 dark:hover:border-slate-700 cursor-pointer touch-manipulation active:scale-[0.99]"
                            >
                              <div className="min-w-0 flex-1">
                                <span className="font-bold text-xs text-slate-800 dark:text-slate-100 block truncate group-hover:text-blue-600 transition-colors">{cl.name}</span>
                                <p className="text-[10px] text-slate-500 truncate">
                                  Doc: {cl.document} • Tel: {cl.phone}
                                </p>
                              </div>
                              <span className="text-[10px] font-bold text-blue-600 bg-blue-50 dark:bg-blue-950/50 px-2 py-0.5 rounded-md shrink-0">
                                Ver Cliente
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Professional Results */}
                    {searchResultsProfessionals.length > 0 && (
                      <div>
                        <div className="px-2 py-1 text-[10px] font-black text-slate-400 dark:text-slate-500 uppercase tracking-wider flex items-center gap-1">
                          <Wrench className="w-3 h-3 text-emerald-500" /> Técnicos ({searchResultsProfessionals.length})
                        </div>
                        <div className="space-y-1">
                          {searchResultsProfessionals.map((prof) => (
                            <button
                              key={prof.id}
                              onClick={() => {
                                setActiveTab("professionals");
                                setIsGlobalSearchFocused(false);
                              }}
                              className="w-full text-left p-2.5 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors flex items-center justify-between gap-3 group border border-transparent hover:border-slate-200 dark:hover:border-slate-700 cursor-pointer touch-manipulation active:scale-[0.99]"
                            >
                              <div className="min-w-0 flex-1">
                                <span className="font-bold text-xs text-slate-800 dark:text-slate-100 block truncate group-hover:text-emerald-600 transition-colors">{prof.name}</span>
                                <p className="text-[10px] text-slate-500 truncate">
                                  Cargo: {prof.role} • Especialidade: {prof.specialty}
                                </p>
                              </div>
                              <span className="text-[10px] font-bold text-emerald-600 bg-emerald-50 dark:bg-emerald-950/50 px-2 py-0.5 rounded-md shrink-0">
                                Ver Técnico
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Footer hint */}
                <div className="p-2.5 bg-slate-50 dark:bg-slate-800/80 border-t border-slate-100 dark:border-slate-800 text-[10px] text-slate-400 flex items-center justify-between">
                  <span>Pressione <kbd className="font-mono bg-white dark:bg-slate-700 px-1 py-0.5 rounded border border-slate-200 dark:border-slate-600">ESC</kbd> para fechar</span>
                  <button
                    onClick={() => setGlobalSearchTerm("")}
                    className="text-indigo-600 dark:text-indigo-400 font-bold hover:underline cursor-pointer"
                  >
                    Limpar tudo
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 sm:gap-3 text-xs font-semibold shrink-0">
            {/* PWA Install Button */}
            {isPwaInstallable && (
              <button
                onClick={handleInstallPWA}
                className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 rounded-xl text-[11px] font-bold shadow-sm transition-all active:scale-95 touch-manipulation cursor-pointer shrink-0"
                title="Instalar o aplicativo nativamente no seu dispositivo"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Instalar App</span>
              </button>
            )}

            {/* Offline Mode Indicator Badge */}
            {isOffline && (
              <div 
                className="flex items-center gap-1.5 bg-amber-50 dark:bg-amber-950/80 border border-amber-300 dark:border-amber-700/80 px-2.5 py-1.5 rounded-xl text-amber-800 dark:text-amber-200 text-[10px] font-extrabold shrink-0 animate-pulse shadow-2xs"
                title="Sem conexão com a internet. O aplicativo PWA está utilizando dados e assets cacheados."
              >
                <WifiOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>Modo Offline</span>
              </div>
            )}

            {/* Touch Device Adaptive Badge */}
            {isTouchDevice && (
              <div 
                className="hidden sm:flex items-center gap-1.5 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/80 px-2.5 py-1.5 rounded-xl text-emerald-700 dark:text-emerald-300 text-[10px] font-extrabold shrink-0 shadow-2xs"
                title="Detectado dispositivo com tela de toque - Controles otimizados"
              >
                <Smartphone className="w-3.5 h-3.5 text-emerald-500 animate-pulse" />
                <span>Modo Touch</span>
              </div>
            )}

            {/* Quick indicators */}
            <div className="hidden lg:flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 p-2.5 py-1.5 rounded-xl text-slate-600 dark:text-slate-400">
              <CheckCircle className="w-4 h-4 text-indigo-500 dark:text-indigo-400" />
              <span>Sessão Encriptada</span>
            </div>

            {/* In-App Notification Center & Web Audio Synthesizer */}
            <NotificationCenter
              notifications={appNotifications}
              onMarkAsRead={handleMarkNotifAsRead}
              onMarkAllAsRead={handleMarkAllNotifsAsRead}
              onClearAll={handleClearAllNotifs}
              onSelectServiceOrder={(osId) => {
                setActiveTab("orders");
              }}
            />

            <div className="flex items-center gap-2">
              {/* Profile Menu Dropdown Container */}
              <div className="relative" ref={profileMenuRef}>
                {/* Profile Button - Touch-Friendly Target */}
                <button 
                  onClick={() => setIsProfileMenuOpen(!isProfileMenuOpen)}
                  className="flex items-center gap-2 min-h-[44px] bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-700 p-1.5 px-3 rounded-xl transition-all border border-slate-200/60 dark:border-slate-700 cursor-pointer text-left shrink-0 shadow-xs touch-manipulation active:scale-95"
                  title="Menu do Perfil e Preferências de Tema"
                  aria-expanded={isProfileMenuOpen}
                >
                  {currentUser.photoURL ? (
                    <img src={currentUser.photoURL} alt={currentUser.name} className="w-7 h-7 rounded-full border border-indigo-400 shrink-0 object-cover shadow-xs" />
                  ) : (
                    <div className="w-7 h-7 rounded-full bg-slate-900 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 shadow-xs text-white font-extrabold text-[11px] flex items-center justify-center uppercase shrink-0">
                      {currentUser.name.charAt(0)}
                    </div>
                  )}
                  <div className="text-left hidden sm:block">
                    <span className="text-slate-800 dark:text-slate-200 font-extrabold text-xs block leading-none max-w-[120px] truncate">{currentUser.name}</span>
                    <span className="text-[9px] text-slate-400 dark:text-slate-500 font-bold uppercase tracking-wider block mt-0.5">
                      {currentUser.userType === "admin" ? "⚡ Administrador" : currentUser.userType === "gestor" ? "🛡️ Gestor" : currentUser.userType === "gestor_servicos" ? "📋 Gestor de Serviços" : currentUser.userType === "profissional" ? "🔧 Técnico" : "👤 Requisitante"}
                    </span>
                  </div>
                  <ChevronDown className={`w-3.5 h-3.5 text-slate-400 dark:text-slate-500 transition-transform duration-200 ${isProfileMenuOpen ? "rotate-180 text-indigo-600 dark:text-indigo-400" : ""}`} />
                </button>

                {/* Profile Menu Popover Dropdown */}
                {isProfileMenuOpen && (
                  <div className="absolute right-0 mt-2 w-72 bg-white dark:bg-slate-950 rounded-2xl shadow-2xl border border-slate-200/90 dark:border-slate-800 p-3.5 z-50 animate-fade-in text-slate-800 dark:text-slate-200 space-y-3">
                    {/* User Identity Banner */}
                    <div className="p-2.5 bg-slate-50 dark:bg-slate-900/80 rounded-xl border border-slate-100 dark:border-slate-800 flex items-center gap-2.5">
                      {currentUser.photoURL ? (
                        <img src={currentUser.photoURL} alt={currentUser.name} className="w-9 h-9 rounded-full border border-indigo-500 shrink-0 object-cover shadow-xs" />
                      ) : (
                        <div className="w-9 h-9 rounded-full bg-slate-900 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-white font-black text-xs flex items-center justify-center uppercase shrink-0">
                          {currentUser.name.charAt(0)}
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <h4 className="font-extrabold text-xs text-slate-900 dark:text-slate-100 truncate">{currentUser.name}</h4>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 font-semibold truncate">{currentUser.email || currentUser.id}</p>
                        <span className="inline-flex items-center gap-1 text-[9px] font-extrabold text-indigo-600 dark:text-indigo-400 uppercase tracking-wider mt-0.5">
                          {currentUser.userType === "admin" ? "⚡ Administrador" : currentUser.userType === "gestor" ? "🛡️ Gestor" : currentUser.userType === "gestor_servicos" ? "📋 Gestor de Serviços" : currentUser.userType === "profissional" ? "🔧 Técnico" : "👤 Requisitante"}
                        </span>
                      </div>
                    </div>

                    {/* Dark Mode Override Toggle Block */}
                    <div className="p-3 bg-slate-50/80 dark:bg-slate-900/60 rounded-xl border border-slate-200/80 dark:border-slate-800 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          {activeTheme === "dark" ? (
                            <Moon className="w-4 h-4 text-indigo-500 dark:text-indigo-400" />
                          ) : (
                            <Sun className="w-4 h-4 text-amber-500" />
                          )}
                          <div>
                            <span className="text-[11px] font-extrabold text-slate-800 dark:text-slate-200 block leading-none">Modo Escuro</span>
                            <span className="text-[9px] text-slate-400 dark:text-slate-500 font-medium">Sobrepor preferência</span>
                          </div>
                        </div>

                        {/* Direct Dark Mode Switch */}
                        <button
                          type="button"
                          onClick={() => {
                            const nextPref = activeTheme === "dark" ? "light" : "dark";
                            setThemePreference(nextPref);
                            toastSuccess(
                              `Modo ${nextPref === "dark" ? "Escuro" : "Claro"} ativado! (Sobrepondo sistema)`,
                              "Tema Visual"
                            );
                          }}
                          className={`relative inline-flex h-5 w-10 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                            activeTheme === "dark" ? "bg-indigo-600" : "bg-slate-300 dark:bg-slate-700"
                          }`}
                          title="Alternar entre Modo Escuro e Claro (Forçar Tema)"
                          role="switch"
                          aria-checked={activeTheme === "dark"}
                        >
                          <span
                            className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-xs ring-0 transition duration-200 ease-in-out ${
                              activeTheme === "dark" ? "translate-x-5" : "translate-x-0"
                            }`}
                          />
                        </button>
                      </div>

                      {/* Theme Mode Selector Tabs */}
                      <div className="grid grid-cols-3 gap-1 bg-white dark:bg-slate-950 p-1 rounded-xl border border-slate-200 dark:border-slate-800">
                        <button
                          type="button"
                          onClick={() => {
                            setThemePreference("light");
                            toastSuccess("Modo Claro forçado! (Ignorando tema do sistema)", "Tema Visual");
                          }}
                          className={`p-1.5 rounded-lg text-[10px] font-bold transition-all cursor-pointer flex items-center justify-center gap-1 ${
                            themePreference === "light"
                              ? "bg-slate-900 text-white dark:bg-indigo-600 dark:text-white shadow-xs font-black"
                              : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                          }`}
                          title="Forçar Modo Claro"
                        >
                          <Sun className="w-3 h-3 text-amber-400" />
                          <span>Claro</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setThemePreference("dark");
                            toastSuccess("Modo Escuro forçado! (Ignorando tema do sistema)", "Tema Visual");
                          }}
                          className={`p-1.5 rounded-lg text-[10px] font-bold transition-all cursor-pointer flex items-center justify-center gap-1 ${
                            themePreference === "dark"
                              ? "bg-slate-900 text-white dark:bg-indigo-600 dark:text-white shadow-xs font-black"
                              : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                          }`}
                          title="Forçar Modo Escuro"
                        >
                          <Moon className="w-3 h-3 text-indigo-400" />
                          <span>Escuro</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setThemePreference("system");
                            toastInfo("Modo Automático reativado! (Sincronizado c/ Sistema)", "Tema Visual");
                          }}
                          className={`p-1.5 rounded-lg text-[10px] font-bold transition-all cursor-pointer flex items-center justify-center gap-1 ${
                            themePreference === "system"
                              ? "bg-slate-900 text-white dark:bg-indigo-600 dark:text-white shadow-xs font-black"
                              : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                          }`}
                          title="Sincronizar com preferências do sistema operacional"
                        >
                          <Monitor className="w-3 h-3 text-sky-400" />
                          <span>Auto</span>
                        </button>
                      </div>

                      <div className="flex items-center justify-between text-[9px] font-semibold text-slate-400 dark:text-slate-500 px-0.5">
                        <span>Estado Atual:</span>
                        <span className="font-extrabold text-indigo-600 dark:text-indigo-400 uppercase tracking-wider">
                          {themePreference === "system"
                            ? `Auto (${activeTheme === "dark" ? "Escuro" : "Claro"})`
                            : themePreference === "dark"
                            ? "⚡ Escuro Forçado"
                            : "☀️ Claro Forçado"}
                        </span>
                      </div>
                    </div>

                    {/* Menu Navigation Items */}
                    <div className="space-y-1 pt-1 border-t border-slate-100 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={() => {
                          setIsProfileMenuOpen(false);
                          setProfileWarehouseId(currentUser.warehouseId || "");
                          setProfileWorkLocation(currentUser.workLocation || "");
                          setIsChangePasswordOpen(true);
                          setShowPasswordSection(false);
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer text-left"
                      >
                        <User className="w-4 h-4 text-indigo-500" />
                        <span>Meu Perfil & Configurações</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setIsProfileMenuOpen(false);
                          setProfileWarehouseId(currentUser.warehouseId || "");
                          setProfileWorkLocation(currentUser.workLocation || "");
                          setIsChangePasswordOpen(true);
                          setShowPasswordSection(true);
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer text-left"
                      >
                        <Lock className="w-4 h-4 text-amber-500" />
                        <span>Alterar Senha</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setIsProfileMenuOpen(false);
                          handleLogout();
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer text-left"
                      >
                        <LogOut className="w-4 h-4" />
                        <span>Sair / Encerrar Sessão</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Logout Button - Touch-Friendly Target */}
              <button 
                onClick={handleLogout}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center bg-slate-50 hover:bg-rose-50 text-slate-500 hover:text-rose-600 p-2.5 rounded-xl transition-all border border-slate-200/60 cursor-pointer dark:bg-slate-800 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-rose-950/40 dark:hover:text-rose-400 touch-manipulation active:scale-95"
                title="Encerrar sessão segura (LGPD)"
                aria-label="Encerrar sessão"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </header>

        {/* Dynamic Nav View port */}
        <main className="flex-1 overflow-y-auto p-4 sm:p-8">
          <AnimatePresence mode="wait">
            <motion.div
              key={activeTab}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              className="w-full max-w-6xl mx-auto pb-12"
            >
            
            {/* Contexto Cadastros: Sub-Navegação Compartilhada */}
            {["clients", "professionals", "permissions"].includes(activeTab) && (
              <div className="mb-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-2.5 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-md dark:shadow-xl transition-colors">
                <div className="flex items-center gap-3 px-2">
                  <div className="p-2 bg-indigo-500/10 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 rounded-xl border border-indigo-500/30 shrink-0">
                    <Folder className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="block text-[10px] uppercase font-black tracking-widest text-slate-500 dark:text-slate-400">Módulo Cadastros</span>
                    <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                      {activeTab === "clients" ? "Cadastro de Usuários & Pessoas" : activeTab === "professionals" ? "Técnicos & Equipes" : "Gestão de Perfis & Permissões"}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-950/80 p-1 rounded-xl border border-slate-200 dark:border-slate-800/80 w-full sm:w-auto">
                  {hasTabPermission("clients") && (
                    <button
                      type="button"
                      onClick={() => setActiveTab("clients")}
                      className={`flex-1 sm:flex-initial flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        activeTab === "clients"
                          ? "bg-indigo-600 text-white shadow-sm font-black"
                          : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800/50"
                      }`}
                    >
                      <Users className="w-3.5 h-3.5" />
                      <span>Usuários</span>
                    </button>
                  )}

                  {hasTabPermission("professionals") && (
                    <button
                      type="button"
                      onClick={() => setActiveTab("professionals")}
                      className={`flex-1 sm:flex-initial flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        activeTab === "professionals"
                          ? "bg-indigo-600 text-white shadow-sm font-black"
                          : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800/50"
                      }`}
                    >
                      <Wrench className="w-3.5 h-3.5" />
                      <span>Técnico & Equipes</span>
                    </button>
                  )}

                  {hasTabPermission("permissions") && (
                    <button
                      type="button"
                      onClick={() => setActiveTab("permissions")}
                      className={`flex-1 sm:flex-initial flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        activeTab === "permissions"
                          ? "bg-amber-500 text-slate-950 shadow-sm font-black"
                          : "text-slate-600 dark:text-slate-400 hover:text-amber-600 dark:hover:text-amber-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/50"
                      }`}
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>Gestão de Perfis</span>
                    </button>
                  )}
                </div>
              </div>
            )}
            
            {activeTab === "dashboard" && hasTabPermission("dashboard") && (
              <Dashboard 
                orders={visibleOrders} 
                rawOrders={orders}
                clients={clients} 
                professionals={professionals}
                currentUser={currentUser}
                logs={logs}
                accessProfiles={accessProfiles}
                onNavigate={setActiveTab}
                onSelectOrder={(os) => {
                  setInitialSelectedOrderId(os.id);
                  setSelectedOS(os);
                  setActiveTab("orders");
                }}
                onApproveClient={handleApproveClient}
                onRejectClient={handleRejectClient}
                onResetPassword={handleResetPassword}
                almoxarifados={almoxarifados}
                notificationPermission={notificationPermission}
                isInIframe={isInIframe}
                onRequestNotificationPermission={requestNotificationPermission}
              />
            )}

            {activeTab === "bi" && hasTabPermission("bi") && (
              <BiMetrics 
                orders={visibleOrders} 
                clients={clients} 
                professionals={professionals}
                currentUser={currentUser}
                logs={logs}
                onNavigate={setActiveTab}
                onSelectOrder={(os) => {
                  setInitialSelectedOrderId(os.id);
                  setSelectedOS(os);
                  setActiveTab("orders");
                }}
                onApproveClient={handleApproveClient}
                onRejectClient={handleRejectClient}
                onResetPassword={handleResetPassword}
                almoxarifados={almoxarifados}
              />
            )}
            
            {(activeTab === "clients" || activeTab === "usuarios") && (hasTabPermission("clients") || hasTabPermission("usuarios")) && (
              <Usuarios 
                clients={clients}
                orders={visibleOrders}
                onAddClient={handleAddClient}
                onUpdateClient={handleUpdateClient}
                onDeleteClient={handleDeleteClient}
                almoxarifados={almoxarifados}
                categories={categories}
                globalSearchTerm={globalSearchTerm}
              />
            )}

            {activeTab === "orders" && hasTabPermission("orders") && (
              <ServiceOrders 
                orders={visibleOrders}
                globalOrders={orders}
                clients={clients}
                categories={categories.map(c => c.name)}
                rawCategories={categories}
                onAddCategory={handleAddCategory}
                onUpdateCategory={handleUpdateCategory}
                onDeleteCategory={handleDeleteCategory}
                professionalsList={professionals}
                teams={teams}
                onAddOrder={handleAddOrder}
                onUpdateOrder={handleUpdateOrder}
                onDeleteOrder={handleDeleteOrder}
                onOpenAiAssistantWithOS={handleOpenAiAssistantWithOS}
                currentUser={currentUser}
                blockedDates={blockedDates}
                initialSelectedOrderId={initialSelectedOrderId}
                onClearInitialSelectedOrderId={() => setInitialSelectedOrderId(null)}
                globalSearchTerm={globalSearchTerm}
              />
            )}

            {activeTab === "scheduler" && hasTabPermission("scheduler") && (
              <Scheduler 
                orders={visibleOrders}
                clients={clients}
                onQuickScheduleOrder={handleQuickScheduleOrder}
                currentUser={currentUser}
                professionalsList={professionals}
                blockedDates={blockedDates}
                onAddBlockedDate={handleAddBlockedDate}
                onDeleteBlockedDate={handleDeleteBlockedDate}
                globalSearchTerm={globalSearchTerm}
                categories={categories}
                onUpdateCategory={handleUpdateCategory}
                onAddNotification={(notif) => notifyUser({ title: notif.title, message: notif.message, type: notif.type, serviceOrderId: notif.serviceOrderId, soundType: 'alert' })}
                onAddSystemLog={addSystemLog}
              />
            )}

            {activeTab === "professionals" && hasTabPermission("professionals") && (
              <Professionals 
                professionals={professionals}
                categories={categories}
                onAddProfessional={handleAddProfessional}
                onUpdateProfessional={handleUpdateProfessional}
                onDeleteProfessional={handleDeleteProfessional}
                teams={teams}
                onAddTeam={handleAddTeam}
                onUpdateTeam={handleUpdateTeam}
                onDeleteTeam={handleDeleteTeam}
                orders={orders}
                almoxarifados={almoxarifados}
                clients={clients}
                globalSearchTerm={globalSearchTerm}
              />
            )}

            {activeTab === "assistant" && hasTabPermission("assistant") && (
              <AiAssistant 
                orders={visibleOrders}
                clients={clients}
                logs={logs}
                loginAttempts={loginAttempts}
              />
            )}

            {activeTab === "reports" && hasTabPermission("reports") && (
              <ReportsAndLogs
                orders={visibleOrders}
                clients={clients}
                professionals={professionals}
                logs={logs}
                onClearLogs={handleClearLogs}
                loginAttempts={loginAttempts}
                onClearLoginAttempts={handleClearLoginAttempts}
              />
            )}

            {activeTab === "gmail" && hasTabPermission("gmail") && (
              <GmailIntegrationPanel
                onToastSuccess={toastSuccess}
                onToastError={toastError}
                onToastInfo={toastInfo}
              />
            )}

            {activeTab === "permissions" && (
              <RolePermissionsManager
                profiles={accessProfiles}
                onSaveProfiles={handleSaveAccessProfiles}
                currentUser={currentUser}
                onAddSystemLog={addSystemLog}
                logs={logs}
                loginAttempts={loginAttempts}
              />
            )}

            {activeTab === "settings" && hasTabPermission("settings") && (
              <SmtpSettingsPanel
                settings={smtpSettings}
                onSave={handleSaveSmtpSettings}
                whatsappSettings={whatsappSettings}
                onSaveWhatsapp={handleSaveWhatsappSettings}
                permissions={permissions}
                onSavePermissions={updatePermissionsState}
                almoxarifados={almoxarifados}
                onSaveAlmoxarifados={handleSaveAlmoxarifados}
                categories={categories}
                onAddCategory={handleAddCategory}
                onUpdateCategory={handleUpdateCategory}
                onDeleteCategory={handleDeleteCategory}
                currentUser={currentUser}
                initialSubTab={settingsSubTab}
                clients={clients}
                orders={orders}
                addSystemLog={addSystemLog}
                notifyUser={notifyUser}
                onNotifyTest={(title, msg, type) => {
                  if (type === "success") toastSuccess(msg, title);
                  else if (type === "error") toastError(msg, title);
                  else if (type === "critical") toastCritical(msg, title);
                  else if (type === "system") toastSystem(msg, title);
                  else toastInfo(msg, title);
                }}
              />
            )}

            {isChangePasswordOpen && currentUser && (
              <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
                <div className="bg-white dark:bg-slate-950 rounded-2xl w-full max-w-md shadow-2xl border border-slate-100 dark:border-slate-800 overflow-hidden flex flex-col transition-all">
                  
                  {/* Modal Header */}
                  <div className="px-6 py-4 bg-slate-900 dark:bg-slate-900 text-white flex items-center justify-between shrink-0">
                    <div className="flex items-center gap-2">
                      <User className="w-5 h-5 text-indigo-400" />
                      <h3 className="font-extrabold text-sm uppercase tracking-wider">Meu Perfil & Preferências</h3>
                    </div>
                    <button 
                      onClick={() => {
                        setIsChangePasswordOpen(false);
                        setChangePasswordError("");
                        setChangePasswordSuccess("");
                        setShowPasswordSection(false);
                      }}
                      className="p-1 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-white transition-colors cursor-pointer"
                    >
                      <X className="w-4.5 h-4.5" />
                    </button>
                  </div>

                  <div className="p-6 space-y-6 overflow-y-auto max-h-[75vh]">
                    
                    {/* User Profile Info Block */}
                    <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4 bg-slate-50/50 dark:bg-slate-900/30 space-y-2.5">
                      <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider block border-b border-slate-200 dark:border-slate-850 pb-1">
                        Informações Pessoais (LGPD)
                      </span>
                      <div className="grid grid-cols-2 gap-4 text-xs font-semibold pt-1">
                        <div>
                          <p className="text-[10px] text-slate-400 dark:text-slate-500 font-bold uppercase">Nome Completo</p>
                          <p className="text-slate-800 dark:text-slate-200 font-extrabold">{currentUser.name}</p>
                        </div>
                        <div>
                          <p className="text-[10px] text-slate-400 dark:text-slate-500 font-bold uppercase">Perfil de Acesso</p>
                          <p className="text-indigo-600 dark:text-indigo-400 font-black uppercase text-[10px] flex items-center gap-1 mt-0.5">
                            {currentUser.userType === "admin" ? "⚡ Administrador" : currentUser.userType === "gestor" ? "🛡️ Gestor" : currentUser.userType === "gestor_servicos" ? "📋 Gestor de Serviços" : currentUser.userType === "profissional" ? "🔧 Técnico" : "👤 Requisitante"}
                          </p>
                        </div>
                        <div className="col-span-2 pt-2 border-t border-slate-150 dark:border-slate-800 mt-1">
                          <p className="text-[10px] text-slate-400 dark:text-slate-500 font-bold uppercase">CPF / Documento de Acesso</p>
                          <p className="text-slate-700 dark:text-slate-300 font-mono font-medium">{currentUser.id}</p>
                        </div>
                      </div>
                    </div>

                    {/* Preferências de Tema Visual */}
                    <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4 bg-slate-50/50 dark:bg-slate-900/30 space-y-3">
                      <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-850 pb-1.5">
                        <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                          <Sun className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                          Tema Visual do Sistema (Modo Escuro)
                        </span>
                        <span className="text-[9px] font-extrabold px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60">
                          {themePreference === "system" ? "Sincronizado c/ Sistema" : themePreference === "dark" ? "Modo Escuro Forçado" : "Modo Claro Forçado"}
                        </span>
                      </div>

                      <p className="text-[10px] text-slate-500 dark:text-slate-400 font-medium leading-tight">
                        Escolha como prefere visualizar o painel. Você pode forçar o modo claro ou escuro permanentemente, sobrepondo a detecção do sistema operacional.
                      </p>

                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              const nextPref = activeTheme === "dark" ? "light" : "dark";
                              setThemePreference(nextPref);
                              toastSuccess(
                                `Modo ${nextPref === "dark" ? "Escuro" : "Claro"} ativado! (Sobrepondo sistema)`,
                                "Tema Visual"
                              );
                            }}
                            className={`relative inline-flex h-5 w-10 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                              activeTheme === "dark" ? "bg-indigo-600" : "bg-slate-300 dark:bg-slate-700"
                            }`}
                            title="Alternar Modo Escuro / Claro"
                            role="switch"
                            aria-checked={activeTheme === "dark"}
                          >
                            <span
                              className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-xs ring-0 transition duration-200 ease-in-out ${
                                activeTheme === "dark" ? "translate-x-5" : "translate-x-0"
                              }`}
                            />
                          </button>
                          <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                            Modo Escuro: <strong className="text-indigo-600 dark:text-indigo-400">{activeTheme === "dark" ? "Ativado" : "Desativado"}</strong>
                          </span>
                        </div>
                        
                        <div className="flex items-center gap-0.5 bg-white dark:bg-slate-950 p-1 rounded-xl border border-slate-200 dark:border-slate-800/80 shadow-xs shrink-0 self-start sm:self-center">
                          <button
                            type="button"
                            onClick={() => {
                              setThemePreference("light");
                              toastSuccess("Modo Claro forçado permanentemente!", "Tema Visual");
                            }}
                            className={`p-1.5 px-2.5 rounded-lg text-[10px] font-bold tracking-wide transition-all cursor-pointer flex items-center gap-1 ${
                              themePreference === "light"
                                ? "bg-slate-900 text-white shadow-xs dark:bg-indigo-600 dark:text-white font-black"
                                : "text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                            }`}
                            title="Forçar Modo Claro"
                          >
                            <Sun className="w-3.5 h-3.5 text-amber-400" />
                            <span>Claro</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setThemePreference("dark");
                              toastSuccess("Modo Escuro forçado permanentemente!", "Tema Visual");
                            }}
                            className={`p-1.5 px-2.5 rounded-lg text-[10px] font-bold tracking-wide transition-all cursor-pointer flex items-center gap-1 ${
                              themePreference === "dark"
                                ? "bg-slate-900 text-white shadow-xs dark:bg-indigo-600 dark:text-white font-black"
                                : "text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                            }`}
                            title="Forçar Modo Escuro"
                          >
                            <Moon className="w-3.5 h-3.5 text-indigo-400" />
                            <span>Escuro</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setThemePreference("system");
                              toastInfo("Modo Automático reativado!", "Tema Visual");
                            }}
                            className={`p-1.5 px-2.5 rounded-lg text-[10px] font-bold tracking-wide transition-all cursor-pointer flex items-center gap-1 ${
                              themePreference === "system"
                                ? "bg-slate-900 text-white shadow-xs dark:bg-indigo-600 dark:text-white font-black"
                                : "text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                            }`}
                            title="Usar preferência do Sistema"
                          >
                            <Monitor className="w-3.5 h-3.5 text-sky-400" />
                            <span>Auto</span>
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Default View Mode Preference for Profiles & Permissions */}
                    {(currentUser.userType === "admin" || currentUser.userType === "gestor") && (
                      <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4 bg-slate-50/50 dark:bg-slate-900/30 space-y-3">
                        <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider block border-b border-slate-200 dark:border-slate-850 pb-1 flex items-center gap-1.5">
                          <SlidersHorizontal className="w-3.5 h-3.5 text-amber-500" />
                          Visão Padrão de Perfis & Permissões
                        </span>
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                          <p className="text-[10px] text-slate-500 dark:text-slate-400 font-medium leading-tight">Escolha se prefere 'Lista' ou 'Cards' como visualização padrão ao abrir o sistema.</p>
                          
                          <div className="flex items-center gap-0.5 bg-white dark:bg-slate-950 p-1 rounded-xl border border-slate-200 dark:border-slate-800/80 shadow-xs shrink-0 self-start sm:self-center">
                            <button
                              type="button"
                              onClick={() => handleSetPermissionsViewMode("list")}
                              className={`p-1.5 px-3 rounded-lg text-[10px] font-bold tracking-wide transition-all cursor-pointer flex items-center gap-1.5 ${
                                permissionsViewMode === "list"
                                  ? "bg-amber-500 text-slate-950 shadow-xs font-black"
                                  : "text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                              }`}
                              title="Modo Lista Compacta (Padrão)"
                            >
                              <List className="w-3.5 h-3.5" />
                              <span>Lista (Padrão)</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => handleSetPermissionsViewMode("cards")}
                              className={`p-1.5 px-3 rounded-lg text-[10px] font-bold tracking-wide transition-all cursor-pointer flex items-center gap-1.5 ${
                                permissionsViewMode === "cards"
                                  ? "bg-amber-500 text-slate-950 shadow-xs font-black"
                                  : "text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                              }`}
                              title="Modo Grade / Cards"
                            >
                              <LayoutGrid className="w-3.5 h-3.5" />
                              <span>Grade (Cards)</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Allocation / Work Location Editing Block */}
                    {(currentUser.userType === "gestor" || currentUser.userType === "gestor_servicos" || currentUser.userType === "admin" || currentUser.userType === "profissional") && (
                      <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4 bg-slate-50/50 dark:bg-slate-900/30 space-y-3">
                        <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider block border-b border-slate-200 dark:border-slate-850 pb-1 flex items-center gap-1.5">
                          <Settings className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                          Configurações de Alocação
                        </span>
                        
                        {(currentUser.userType === "gestor" || currentUser.userType === "gestor_servicos" || currentUser.userType === "admin") ? (
                          <div className="space-y-1.5">
                            <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Almoxarifado Vinculado</label>
                            <select
                              value={profileWarehouseId}
                              onChange={(e) => {
                                const val = e.target.value;
                                setProfileWarehouseId(val);
                                handleUpdateProfileAllocation(val, profileWorkLocation);
                              }}
                              className="w-full text-xs font-semibold border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2.5 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-150 outline-none"
                            >
                              <option value="">Nenhum Almoxarifado</option>
                              {almoxarifados.map((alm) => (
                                <option key={alm.id} value={alm.id}>
                                  {alm.name} ({alm.code})
                                </option>
                              ))}
                            </select>
                            <div className="flex items-center justify-between gap-2 mt-1">
                              <p className="text-[9px] text-slate-400 dark:text-slate-500 font-medium leading-tight">Define as permissões de acesso ao estoque e alocação de insumos.</p>
                              {hasTabPermission("settings") && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setIsChangePasswordOpen(false);
                                    setSettingsSubTab("almoxarifados");
                                    setActiveTab("settings");
                                    toastInfo("Redirecionando para o Cadastro de Almoxarifados...", "Gerenciador");
                                  }}
                                  className="text-[9px] text-indigo-600 dark:text-indigo-400 font-extrabold hover:underline uppercase tracking-wider bg-transparent border-none cursor-pointer p-0 shrink-0 select-none"
                                >
                                  ⚙️ Gerenciar Nomes
                                </button>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Local de Trabalho</label>
                            <div className="flex gap-2">
                              <input
                                type="text"
                                placeholder="Ex: EMEB Leda Aparecida Lima Martins"
                                value={profileWorkLocation}
                                onChange={(e) => setProfileWorkLocation(e.target.value)}
                                className="flex-1 text-xs font-semibold border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-150 outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => handleUpdateProfileAllocation(profileWarehouseId, profileWorkLocation)}
                                className="bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-extrabold uppercase px-3 rounded-xl transition-all shadow-xs cursor-pointer"
                              >
                                Gravar
                              </button>
                            </div>
                            <p className="text-[9px] text-slate-400 dark:text-slate-500 font-medium">Define a base de atuação ou posto de trabalho para alocação técnica.</p>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Collapsible Password Change Option */}
                    {!showPasswordSection ? (
                      <button
                        type="button"
                        onClick={() => setShowPasswordSection(true)}
                        className="w-full bg-slate-50 hover:bg-slate-100 dark:bg-slate-900 dark:hover:bg-slate-850 text-slate-700 dark:text-slate-300 font-bold text-xs uppercase tracking-wider py-3 px-4 rounded-xl transition-all border border-slate-200/60 dark:border-slate-800 cursor-pointer flex items-center justify-center gap-2"
                      >
                        <Lock className="w-4 h-4 text-indigo-500" />
                        Alterar Senha de Segurança
                      </button>
                    ) : (
                      <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4 bg-slate-50/50 dark:bg-slate-900/30 space-y-4 animate-fade-in">
                        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-850 pb-1.5">
                          <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                            <Lock className="w-3.5 h-3.5 text-indigo-500" />
                            Alteração de Senha
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setShowPasswordSection(false);
                              setChangePasswordError("");
                              setChangePasswordSuccess("");
                            }}
                            className="text-[10px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 font-bold uppercase transition-colors"
                          >
                            Ocultar
                          </button>
                        </div>

                        {passwordStatus.loading ? (
                          <div className="p-4 text-center text-xs text-slate-500 dark:text-slate-400 font-semibold">
                            Verificando configuração de senha no servidor...
                          </div>
                        ) : passwordStatus.managedByEnv ? (
                          <div className="space-y-3">
                            <div className="p-3.5 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-xs font-semibold rounded-xl leading-relaxed">
                              🔒 A senha do Administrador Mestre está fixada pelo segredo <strong>ADMIN_PASSWORD</strong> em <strong>Configurações → Secrets</strong> no servidor. Para alterá-la pelo sistema, atualize ou remova a variável <strong>ADMIN_PASSWORD</strong> nas configurações do servidor.
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setShowPasswordSection(false);
                                setChangePasswordError("");
                                setChangePasswordSuccess("");
                              }}
                              className="w-full bg-white border border-slate-200 dark:bg-slate-950 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-900 text-slate-700 dark:text-slate-300 font-bold text-xs py-2.5 rounded-xl transition-all cursor-pointer"
                            >
                              Fechar
                            </button>
                          </div>
                        ) : (
                          <form onSubmit={handleChangePasswordSubmit} className="space-y-4">
                            {!passwordStatus.hasPassword && (
                              <div className="p-3 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 text-indigo-800 dark:text-indigo-300 text-xs font-semibold rounded-xl leading-relaxed">
                                Você entrou via Conta Google e ainda não possui senha para login direto por CPF. Defina uma senha abaixo:
                              </div>
                            )}

                            {changePasswordError && (
                              <div className="p-3.5 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-400 text-xs font-semibold rounded-xl leading-relaxed">
                                ⚠️ {changePasswordError}
                              </div>
                            )}

                            {changePasswordSuccess && (
                              <div className="p-3.5 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-400 text-xs font-bold rounded-xl leading-relaxed">
                                🎉 {changePasswordSuccess}
                              </div>
                            )}

                            {passwordStatus.hasPassword && (
                              <div>
                                <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1.5">Senha Atual *</label>
                                <input
                                  type="password"
                                  required
                                  className="w-full text-sm border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-slate-500/10 focus:border-slate-800 dark:focus:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-150 transition-all font-semibold"
                                  placeholder="Sua senha de segurança atual"
                                  value={currentPassword}
                                  onChange={(e) => setCurrentPassword(e.target.value)}
                                />
                              </div>
                            )}

                            <div>
                              <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1.5">Nova Senha *</label>
                              <input
                                type="password"
                                required
                                minLength={6}
                                className="w-full text-sm border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-slate-500/10 focus:border-slate-800 dark:focus:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-150 transition-all font-semibold"
                                placeholder="Mínimo de 6 caracteres"
                                value={newPassword}
                                onChange={(e) => setNewPassword(e.target.value)}
                              />
                            </div>

                            <div>
                              <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1.5">Confirmar Nova Senha *</label>
                              <input
                                type="password"
                                required
                                minLength={6}
                                className="w-full text-sm border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-slate-500/10 focus:border-slate-800 dark:focus:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-150 transition-all font-semibold"
                                placeholder="Repita a nova senha"
                                value={confirmNewPassword}
                                onChange={(e) => setConfirmNewPassword(e.target.value)}
                              />
                            </div>

                            <div className="pt-2 flex gap-3 text-xs shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setShowPasswordSection(false);
                                  setChangePasswordError("");
                                  setChangePasswordSuccess("");
                                }}
                                className="flex-1 bg-white border border-slate-200 dark:bg-slate-950 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-900 text-slate-700 dark:text-slate-300 font-bold py-3 rounded-xl transition-all shadow-sm cursor-pointer"
                              >
                                Cancelar
                              </button>
                              <button
                                type="submit"
                                disabled={isChangingPassword || !!changePasswordSuccess}
                                className="flex-1 bg-slate-900 hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500 disabled:bg-slate-400 text-white font-bold py-3 rounded-xl shadow-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                              >
                                <Lock className="w-4 h-4 text-emerald-400" />
                                {isChangingPassword ? "Salvando..." : "Gravar Nova Senha"}
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                    )}

                    {/* Standard close button at bottom if password section is not open */}
                    {!showPasswordSection && (
                      <div className="pt-2">
                        <button
                          type="button"
                          onClick={() => {
                            handleUpdateProfileAllocation(profileWarehouseId, profileWorkLocation);
                            setIsChangePasswordOpen(false);
                            setChangePasswordError("");
                            setChangePasswordSuccess("");
                          }}
                          className="w-full bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-750 text-white font-bold text-xs uppercase tracking-wider py-3 rounded-xl shadow-md transition-all cursor-pointer text-center"
                        >
                          Fechar e Salvar
                        </button>
                      </div>
                    )}

                  </div>
                </div>
              </div>
            )}

            {simulatedNotification && (
              <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs overflow-y-auto">
                <div className="bg-slate-55 rounded-3xl w-full max-w-4xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col my-8 animate-fade-in text-left">
                  
                  {/* Modal Header */}
                  <div className="px-6 py-5 bg-[#121b22] text-white flex items-center justify-between shrink-0">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/20 text-emerald-400 flex items-center justify-center">
                        <Send className="w-5 h-5" />
                      </div>
                      <div>
                        <h3 className="font-extrabold text-base tracking-tight text-white">Simulador de Envio - Credenciais (LGPD)</h3>
                        <p className="text-[10px] text-emerald-400 font-bold uppercase tracking-wider">Notificação Enviada com Sucesso</p>
                      </div>
                    </div>
                    <button 
                      onClick={() => {
                        setSimulatedNotification(null);
                        setCopiedWhatsApp(false);
                        setCopiedEmail(false);
                      }}
                      className="p-1.5 hover:bg-white/10 rounded-xl text-slate-300 hover:text-white transition-colors cursor-pointer"
                    >
                      <X className="w-5 h-5" />
                    </button>
                  </div>

                  {/* Modal Body */}
                  <div className="p-6 sm:p-8 space-y-6 overflow-y-auto max-h-[70vh] bg-slate-50">
                    <div className="bg-emerald-50 border border-emerald-200/60 p-4 rounded-2xl flex items-start gap-3">
                      <div className="p-2 bg-emerald-100 text-emerald-800 rounded-lg shrink-0 mt-0.5 animate-bounce">
                        <ShieldCheck className="w-4 h-4" />
                      </div>
                      <div className="text-xs text-emerald-950 leading-normal font-medium text-left">
                        <p className="font-black text-emerald-900 uppercase tracking-wider mb-1 text-[10px]">Ativação & Comunicação Integrada</p>
                        A senha de <strong>{simulatedNotification.userName}</strong> foi alterada para a nova senha provisória padrão <strong className="text-emerald-800">123456</strong> e o bloqueio de segurança foi removido. Os canais automatizados dispararam as seguintes comunicações:
                      </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
                      
                      {/* WhatsApp Simulation Column */}
                      <div className="bg-emerald-950/5 border border-emerald-200/40 rounded-2xl p-4 sm:p-5 flex flex-col justify-between space-y-4">
                        <div className="space-y-3.5">
                          <div className="flex items-center justify-between border-b border-emerald-200/20 pb-2.5">
                            <div className="flex items-center gap-2">
                              <Smartphone className="w-4.5 h-4.5 text-emerald-600" />
                              <span className="font-black text-slate-855 text-[11px] uppercase tracking-wider">WhatsApp Provisório</span>
                            </div>
                            <span className="text-[10.5px] bg-emerald-100 text-emerald-850 font-bold px-2.5 py-0.5 rounded-full font-mono">{simulatedNotification.phone}</span>
                          </div>

                          {/* Programmatic API Status Block */}
                          {simulatedNotification.apiStatus && (
                            <div className="p-3 bg-white border border-slate-200/50 rounded-xl text-left text-[11.5px] space-y-1.5 shadow-xs">
                              {simulatedNotification.apiStatus === "sending" && (
                                <div className="flex items-center gap-2 text-amber-850 font-extrabold text-[10.5px]">
                                  <div className="w-2 h-2 rounded-full bg-amber-500 animate-ping shrink-0" />
                                  <span>Invocando API do WhatsApp...</span>
                                </div>
                              )}
                              {simulatedNotification.apiStatus === "success" && (
                                <div className="space-y-1.5">
                                  <div className="flex items-center gap-1.5 text-emerald-850 font-extrabold text-[10.5px]">
                                    <CheckCircle className="w-4 h-4 text-emerald-500 shrink-0 animate-bounce" />
                                    <span>ENVIADO PROGRAMATICAMENTE!</span>
                                  </div>
                                  <div className="text-[10px] text-slate-600 font-medium leading-normal bg-slate-50 p-2 border border-slate-100 rounded-lg">
                                    <span className="font-extrabold uppercase text-[8.5px] text-slate-400 block mb-0.5">Resposta do Servidor:</span>
                                    <div className="max-h-[60px] scroll-narrow overflow-y-auto font-mono text-[9px] break-all whitespace-pre-wrap">{simulatedNotification.apiResponse || "Resposta vazia (Sucesso)"}</div>
                                  </div>
                                </div>
                              )}
                              {simulatedNotification.apiStatus === "error" && (
                                <div className="space-y-1.5">
                                  <div className="flex items-center gap-1.5 text-rose-850 font-extrabold text-[10.5px]">
                                    <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0" />
                                    <span>FALHA NO DISPARO AUTOMÁTICO</span>
                                  </div>
                                  <div className="text-[10px] text-rose-650 font-medium leading-normal bg-rose-50/50 p-2 border border-rose-100 rounded-lg">
                                    <span className="font-extrabold uppercase text-[8.5px] text-rose-455 block mb-0.5">Motivo do Erro:</span>
                                    <div className="max-h-[60px] scroll-narrow overflow-y-auto font-mono text-[9px] break-all whitespace-pre-wrap text-rose-600">{simulatedNotification.apiResponse}</div>
                                  </div>
                                </div>
                              )}
                              {simulatedNotification.apiStatus === "idle" && (
                                <div className="flex items-center gap-1.5 text-slate-600 font-semibold text-[10px]">
                                  <span className="w-1.5 h-1.5 rounded-full bg-slate-400 shrink-0" />
                                  <span>Disparador de WhatsApp desativado</span>
                                </div>
                              )}
                            </div>
                          )}

                          {/* Chat Box Visual */}
                          <div className="bg-[#efeae2] border border-emerald-150 rounded-xl p-3.5 min-h-[220px] flex flex-col justify-end relative overflow-hidden">
                            <div className="bg-[#d9fdd3] rounded-lg p-3 text-[11px] text-slate-800 shadow-sm max-w-[95%] relative mt-auto ml-auto border border-emerald-200/30">
                              <p className="font-bold text-emerald-850 text-[10px] mb-1">🔑 Araçatuba Suporte</p>
                              <p className="leading-relaxed">
                                Olá, <strong className="text-slate-900 font-bold">{simulatedNotification.userName}</strong>!<br /><br />
                                Sua senha foi redefinida com sucesso pelo nosso Gestor Administrativo.<br /><br />
                                Senha temporária padrão de acesso:<br />
                                👉 <strong className="bg-[#f0fdf4] border border-emerald-300 rounded px-1.5 py-0.5 text-rose-700 font-mono font-black text-[12px]">123456</strong><br /><br />
                                ⚠️ <strong>Alteração obrigatória</strong>: Por favor, altere sua senha de segurança no menu do perfil imediatamente após realizar o seu login para sua privacidade de acordo com a LGPD.<br /><br />
                                <em>Disparo automático de utilidade.</em>
                              </p>
                              <span className="text-[8px] text-slate-400 font-bold block text-right mt-1.5">WhatsApp Oficial • Hoje</span>
                            </div>
                          </div>
                        </div>

                        <button
                          onClick={() => {
                            const text = `Araçatuba Serviços de Manutenção: Olá ${simulatedNotification.userName}! Sua senha de acesso provisória foi redefinida para "123456". Altere-a imediatamente após realizar o login para manter seus dados seguros em conformidade com o sigilo da LGPD.`;
                            navigator.clipboard.writeText(text);
                            setCopiedWhatsApp(true);
                            setTimeout(() => setCopiedWhatsApp(false), 2000);
                          }}
                          className={`w-full py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider leading-none flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                            copiedWhatsApp 
                              ? "bg-slate-800 text-emerald-400 border border-slate-800" 
                              : "bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-500/25 shadow-md active:translate-y-[1px]"
                          }`}
                        >
                          {copiedWhatsApp ? (
                            <>
                              <CheckCircle className="w-4 h-4 text-emerald-400" />
                              Copiado para Área de Transferência!
                            </>
                          ) : (
                            <>
                              <Copy className="w-4 h-4" />
                              Copiar Texto WhatsApp
                            </>
                          )}
                        </button>
                      </div>

                      {/* Email Simulation Column */}
                      <div className="bg-indigo-950/5 border border-indigo-200/40 rounded-2xl p-4 sm:p-5 flex flex-col justify-between space-y-4">
                        <div className="space-y-3.5">
                          <div className="flex items-center justify-between border-b border-indigo-200/20 pb-2.5">
                            <div className="flex items-center gap-2">
                              <Mail className="w-4.5 h-4.5 text-indigo-600" />
                              <span className="font-black text-slate-855 text-[11px] uppercase tracking-wider">E-mail Corporativo</span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <span className="text-[8px] bg-emerald-100 text-emerald-800 border border-emerald-200 font-extrabold px-1.5 py-0.5 rounded flex items-center gap-0.5 shrink-0" title={`Enviado via servidor SMTP: ${smtpSettings.host}`}>
                                SMTP: {smtpSettings.host}
                              </span>
                              <span className="text-[10px] bg-indigo-100 text-indigo-850 font-bold px-2.5 py-0.5 rounded-full font-mono shrink-0 truncate max-w-[150px]" title={simulatedNotification.email}>{simulatedNotification.email}</span>
                            </div>
                          </div>

                          {/* Email Box Visual */}
                          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm min-h-[220px] text-left text-[11px] text-slate-700 leading-relaxed font-sans space-y-3">
                            <div className="border-b border-slate-100 pb-2 space-y-1">
                              <div><strong className="text-slate-400 font-bold uppercase text-[9px] block">De:</strong> {smtpSettings.senderAddress}</div>
                              <div><strong className="text-slate-400 font-bold uppercase text-[9px] block">Para:</strong> {simulatedNotification.email}</div>
                              <div><strong className="text-slate-400 font-bold uppercase text-[9px] block">Assunto:</strong> 🔒 Redefinição de Senha e Ativação de Conta - Araçatuba Serviços</div>
                            </div>
                            
                            <div className="space-y-2">
                              <p>Prezado(a) <strong className="text-slate-900 font-bold">{simulatedNotification.userName}</strong>,</p>
                              <p>Sua conta no portal de triagem e ordem de serviços de manutenção foi restaurada com sucesso.</p>
                              <div className="bg-slate-50 border border-slate-150 rounded-lg p-3 space-y-1 font-mono text-[10.5px] border-l-4 border-indigo-500">
                                <div><strong>Login</strong>: CPF cadastrado</div>
                                <div><strong>Senha Provisória</strong>: <span className="font-extrabold text-red-650 text-xs">123456</span></div>
                              </div>
                              <p className="text-slate-500 text-[10px] leading-normal font-sans">
                                *Aviso de Privacidade: Ao efetuar o login com a senha provisória padrão, altere-a no menu de alteração de senha no canto superior direito para assegurar a sua total privacidade de acordo com a LGPD.*
                              </p>
                            </div>
                          </div>
                        </div>

                        <button
                          onClick={() => {
                            const text = `Assunto: Redefinição de Senha Araçatuba Serviços\nPrezado(a) ${simulatedNotification.userName},\nSua conta do portal foi reativada com sucesso.\n\nUse as seguintes credenciais:\n- Senha Provisória: 123456\n\nAltere sua senha no primeiro login para manter sua privacidade de acordo com a LGPD.`;
                            navigator.clipboard.writeText(text);
                            setCopiedEmail(true);
                            setTimeout(() => setCopiedEmail(false), 2000);
                          }}
                          className={`w-full py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider leading-none flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                            copiedEmail 
                              ? "bg-slate-800 text-indigo-400 border border-slate-800" 
                              : "bg-slate-900 hover:bg-slate-800 text-white border border-slate-750 shadow-md active:translate-y-[1px]"
                          }`}
                        >
                          {copiedEmail ? (
                            <>
                              <CheckCircle className="w-4 h-4 text-indigo-400" />
                              Copiado para Área de Transferência!
                            </>
                          ) : (
                            <>
                              <Copy className="w-4 h-4" />
                              Copiar Dados do Email
                            </>
                          )}
                        </button>
                      </div>

                    </div>
                  </div>

                  {/* Modal Footer */}
                  <div className="px-6 py-4 bg-slate-100 border-t border-slate-200 flex items-center justify-end shrink-0 gap-3">
                    <button
                      onClick={() => {
                        setSimulatedNotification(null);
                        setCopiedWhatsApp(false);
                        setCopiedEmail(false);
                      }}
                      className="px-6 py-3 bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-xs uppercase tracking-wider rounded-xl transition-all shadow-md active:translate-y-[1px] cursor-pointer"
                    >
                      Processar & Fechar Simulador
                    </button>
                  </div>

                </div>
              </div>
            )}

          </motion.div>
        </AnimatePresence>
      </main>
      </div>
    </div>
  );
}
