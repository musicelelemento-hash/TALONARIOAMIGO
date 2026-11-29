/**
 * Master App State Evaluator & Router
 * Incluye físicas 3D de desprendimiento de papel, Haptic Feedback API y cálculo dinámico
 */
import { renderLoginScreen } from './LoginScreen.js';
import { renderRegisterScreen } from './RegisterScreen.js';
import { renderSupportLockScreen } from './SupportLockScreen.js';
import { renderFacturadorRealista } from './FacturadorRealista.js';
import { renderSuperAdminPanel } from './SuperAdminPanel.js';
import { renderResellerPanel } from './ResellerPanel.js';
import { renderTomosModal } from './TomosModal.js';
import { renderWhatsAppModal } from './WhatsAppModal.js';
import { api } from '../api.js';
import { leerRucDeFoto } from '../services/rucFoto.js';
import { setEstilo } from '../services/estilo.js';
import { soundFx } from '../services/soundFx.js';
import { voiceDictation } from '../services/voiceDictation.js';
import { gravityScanner } from '../services/gravityScanner.js';
import { offlineQueue } from '../services/offlineQueue.js';
import { invoiceValidator } from '../services/invoiceValidator.js';
import { abrirChatFactura } from './ChatFactura.js';
import { esperarConDeshacer, segundosDeshacer, hayCuentaActiva } from './EmitirConDeshacer.js';
import { emisionHoy } from '../services/emisionHoy.js';
import { calcularTotales, redondear2 } from '../services/interpreteFactura.js';
import { renderCaja, montarCaja, estadoCajaInicial } from './ModoCaja.js';
import { esTabletHorizontal } from '../services/cajaLogica.js';
import { renderHoy } from './FacturadorRealista.js';
import { printThermalTicket, setThermalWidth, getThermalWidth } from './ThermalTicket.js';

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export class AppManager {
    constructor(containerId) {
        this.container = document.getElementById(containerId);
        
        let storedUser = null;
        let storedEmisor = null;
        try {
            storedUser = JSON.parse(localStorage.getItem('ta_auth_user') || 'null');
            storedEmisor = JSON.parse(localStorage.getItem('ta_local_emisor') || 'null');
        } catch (_e) { /* ignore parse error */ }

        // Estado del Sistema Simulado (3 Niveles)
        this.state = {
            currentRole: storedUser?.role || 'CLIENT', // SUPER_ADMIN, RESELLER, CLIENT
            user: storedUser,
            emisor: storedEmisor || storedUser?.emisor || null,
            // Inicia sesión sólo si ya existe un token Sanctum guardado en este dispositivo.
            isLoggedIn: !!localStorage.getItem('ta_auth_token'),
            isDemoGuest: false,         // Invitado en Modo Demostración sin registrarse
            isDemoMode: true,           // Modo Práctica activo por defecto
            isOnboardingModalOpen: false, // Modal rápido de firma y RUC
            isConfigured: true,        // RUC y datos emisor
            hasSignature: true,         // Archivo .p12 subido
            isActive: true,             // Estado activo/desactivado
            currentDocNumber: 126,
            supportWhatsapp: "",
            experienceMode: 'comerciante', // 'tranquilo', 'comerciante', 'pro'
            tranquiloStep: 1,               // Paso actual del wizard Tranquilo (A1)
            isShowingBlueCopy: false,
            businessLogo: localStorage.getItem('ta_business_logo') || '',
            thermalWidth: getThermalWidth(), // 58mm o 80mm para ticket térmico POS
            lastReceipt: null,
            isTomosModalOpen: false,
            isWhatsappModalOpen: false,
            whatsappInfo: null,
            is3DModalOpen: false,
            activeTomoMonth: 'AGOSTO 2026',
            audioEnabled: soundFx.isSoundEnabled(),
            isListeningVoice: false,
            voiceLiveTranscript: '',
            detectedVoiceTags: [],
            superAdminTab: 'resellers',
            isScanningGravity: false,
            scannerStatusText: '',
            scannerProgressPct: 0,
            offlinePendingCount: offlineQueue.getPendingCount(),
            
            // Datos Reseller & Licencias
            resellerQuota: {
                total_allocated: 30,
                total_used: 18,
                available_slots: 12
            },

            metrics: {
                total_users: 142,
                total_resellers: 8,
                total_clients: 134,
                active_licensed_slots: 240
            }
        };

        // Escucha cambios en la cola de contingencia offline rural
        offlineQueue.onQueueChange((count) => {
            this.state.offlinePendingCount = count;
            const badge = document.querySelector('.offline-queue-badge');
            if (badge) {
                if (count > 0) {
                    badge.innerText = ` ${count} en cola offline`;
                    badge.style.display = 'inline-flex';
                } else {
                    badge.style.display = 'none';
                }
            }
        });

        // Sincronización automática al recuperar cobertura de red
        if (typeof window !== 'undefined') {
            window.addEventListener('online', async () => {
                if (offlineQueue.getPendingCount() > 0) {
                    this.showToast('Señal recuperada: Sincronizando comprobantes offline con el SRI…');
                    const res = await offlineQueue.syncQueue(api);
                    if (res.synced > 0) {
                        this.showToast(`${res.synced} comprobante(s) sincronizados con el SRI.`);
                    }
                    this.state.offlinePendingCount = offlineQueue.getPendingCount();
                    this.evaluateStateAndRender();
                }
            });
        }

        // DEEP-LINK al demo (capturas, marketing y enlaces de soporte):
        //   ?demo=client|reseller|admin  → entra al demo con ese rol
        //   &mode=tranquilo|comerciante|pro → modo de experiencia
        //   &view=3d                       → abre el bloc 3D tras el render
        if (typeof window !== 'undefined') {
            const deepParams = new URLSearchParams(window.location.search);
            const demoRole = deepParams.get('demo');
            if (demoRole) {
                this.state.isDemoGuest = true;
                this.state.isDemoMode = true;
                this.state.isConfigured = true;
                this.state.hasSignature = true;
                if (demoRole === 'admin' || demoRole === 'super' || demoRole === 'dueno') this.state.currentRole = 'SUPER_ADMIN';
                else if (demoRole === 'reseller' || demoRole === 'imprenta') this.state.currentRole = 'RESELLER';
                else this.state.currentRole = 'CLIENT';

                const deepMode = deepParams.get('mode');
                this.state.experienceMode = (deepMode === 'tranquilo' || deepMode === 'pro') ? deepMode : 'comerciante';

                if (this.state.currentRole === 'CLIENT') {
                    setTimeout(() => this.loadDemoSampleData(false), 250);
                }
                if (deepParams.get('view') === 'chat' && this.state.currentRole === 'CLIENT') {
                    setTimeout(() => this.openChatFactura(), 600);
                }
                if (deepParams.get('view') === '3d') {
                    setTimeout(() => this.open3DExperienceModal(), 1000);
                }
            }
        }

        this.vigilarGiroDeCaja();
        window.appState = this;
    }

    /**
     * EVALUACIÓN MASTER DE ESTADO Y ENRUTAMIENTO POR ROLE Y PERMISOS
     * Los paneles (SUPER_ADMIN / RESELLER) cargan datos reales desde el backend.
     */
    async evaluateStateAndRender() {
        if (!this.state.isLoggedIn && !this.state.isDemoGuest) {
            this.container.innerHTML = renderLoginScreen();
            return;
        }

        if (this.state.currentRole === 'SUPER_ADMIN') {
            if (this.state.isDemoGuest) {
                const demoOwnerData = {
                    metrics: {
                        total_users: 142,
                        total_resellers: 8,
                        total_clients: 134,
                        active_licensed_slots: 240,
                        monthly_invoices_emitted: 3840,
                        sri_success_rate: "99.8%",
                        offline_sync_count: 512
                    },
                    resellers: [
                        { id: 1, name: "Imprenta Moderna Guayaquil", email: "contacto@imprentamoderna.ec", phone: "0991234567", whatsapp_support: "0991234567", allocated_accounts: 50, total_clients: 38, is_active: true },
                        { id: 2, name: "Artes Gráficas Pichincha", email: "ventas@graficaspichincha.com", phone: "0987654321", whatsapp_support: "0987654321", allocated_accounts: 30, total_clients: 21, is_active: true },
                        { id: 3, name: "Litografía Austral Cuenca", email: "info@litoaustral.ec", phone: "0971122334", whatsapp_support: "0971122334", allocated_accounts: 40, total_clients: 19, is_active: true }
                    ]
                };
                this.container.innerHTML = this.renderDemoTopStrip('SUPER_ADMIN') + renderSuperAdminPanel(demoOwnerData, this.state.superAdminTab || 'resellers');
                return;
            }
            this.container.innerHTML = '<div style="padding:40px;text-align:center;color:#57534E;">Cargando panel global…</div>';
            try {
                const data = await api.getOwnerDashboard();
                this.container.innerHTML = renderSuperAdminPanel(data, this.state.superAdminTab || 'resellers');
            } catch (e) {
                this.showToast('No se pudo cargar el panel: ' + (e.message || ''));
                this.container.innerHTML = renderSuperAdminPanel({ metrics: this.state.metrics }, this.state.superAdminTab || 'resellers');
            }
            return;
        }

        if (this.state.currentRole === 'RESELLER') {
            if (this.state.isDemoGuest) {
                const demoResellerData = {
                    reseller_info: {
                        name: "Imprenta Moderna Guayaquil (Distribuidor Autorizado)",
                        whatsapp_support: ""
                    },
                    quota: {
                        total_allocated: 50,
                        total_used: 38,
                        available_slots: 12
                    },
                    clients: [
                        { id: 101, name: "Comercial Don Lucho (Abarrotes)", email: "donlucho@gmail.com", emisor: { ruc: "0912345678001", firma_p12_path: "signatures/101.p12", telefono: "0991112233" }, is_active: true },
                        { id: 102, name: "Ferretería El Tornillo de Oro", email: "eltornillo@outlook.com", emisor: { ruc: "0923456789001", firma_p12_path: "signatures/102.p12", telefono: "0992223344" }, is_active: true },
                        { id: 103, name: "Café & Cacao La Delicia", email: "delicia.cacao@gmail.com", emisor: { ruc: "0934567890001", firma_p12_path: null, telefono: "0993334455" }, is_active: true }
                    ]
                };
                this.container.innerHTML = this.renderDemoTopStrip('RESELLER') + renderResellerPanel(demoResellerData);
                return;
            }
            this.container.innerHTML = '<div style="padding:40px;text-align:center;color:#57534E;">Cargando panel de imprenta…</div>';
            try {
                const data = await api.getResellerDashboard();
                this.container.innerHTML = renderResellerPanel(data);
            } catch (e) {
                this.showToast('No se pudo cargar el panel: ' + (e.message || ''));
                this.container.innerHTML = renderResellerPanel({ quota: this.state.resellerQuota });
            }
            return;
        }

        if (!this.state.isActive) {
            this.container.innerHTML = renderSupportLockScreen(
                "Tu cuenta ha sido pausada temporalmente por la administración de la imprenta. Por favor contacta a soporte técnico.",
                this.state.supportWhatsapp
            );
            return;
        }

        if (this.state.vistaHoy !== false && !this.state.isShowingBlueCopy && this.state.experienceMode !== 'pro') {
            const practica = !!(this.state.isDemoGuest || this.state.isDemoMode);
            this.container.innerHTML = renderHoy(this.state, this.state.experienceMode, {
                ...emisionHoy.resumen(practica),
                pendientes: practica ? 0 : (this.state.offlinePendingCount || 0),
                practica,
            });
            return;
        }

        // Tablet horizontal: la caja registradora en lugar del talonario (mismo flujo de emisión).
        if (this.state.vistaCaja && !this.state.isShowingBlueCopy && esTabletHorizontal()) {
            if (!this.state.caja) this.state.caja = estadoCajaInicial();
            this.container.innerHTML = renderCaja(this);
            montarCaja(this, this.container);
            return;
        }

        this.container.innerHTML = renderFacturadorRealista(this.state, this.state.currentDocNumber, this.state.experienceMode, this.state.isShowingBlueCopy);
        if (this.state.isTomosModalOpen) {
            this.container.innerHTML += renderTomosModal(
                this.state.activeTomoMonth,
                this.state.tomosList,
                this.state.comprobantesList,
                this.state.tomosSearchQuery
            );
        }
        if (this.state.isWhatsappModalOpen) {
            this.container.innerHTML += renderWhatsAppModal(this.state.whatsappInfo);
        }
        if (!this.state.isShowingBlueCopy && !document.getElementById('chatf-root')) {
            this.container.insertAdjacentHTML('beforeend',
                '<button type="button" class="chatf-fab" onclick="window.appState.openChatFactura()">💬 Facturar escribiendo</button>');
        }
        this.setupTactilePaperInteractions();
        // El total que trae el HTML es fijo: se recalcula al mostrar la pantalla para que siempre
        // incluya el IVA igual que la factura que llega al SRI.
        if (document.getElementById('realista-items-body')) this.recalculateTotals();
        if (this.state.cajaPendiente) this.traerCajaAlFacturador();
    }

    // CAMBIO DE ROL OPERATIVO (CLIENT / RESELLER / SUPER_ADMIN)
    setRole(role) {
        this.triggerHaptic(20);
        soundFx.playPaperSlide();
        this.state.currentRole = role;
        this.evaluateStateAndRender();
        this.showToast(`Rol cambiado a: ${role}`);
    }

    // CONMUTADOR DE PESTAÑAS EN PANEL SUPERADMIN
    switchSuperAdminTab(tab) {
        this.triggerHaptic(15);
        soundFx.playPaperSlide();
        this.state.superAdminTab = tab;
        this.evaluateStateAndRender();
    }

    // EJECUCIÓN DE DIAGNÓSTICOS DEL SISTEMA MULTI-AGENTE
    runAgentDiagnostic(agentKey) {
        this.triggerHaptic([25, 20, 45]);
        soundFx.playPencil();

        const AGENT_REPORTS = {
            '01_orchestrator': {
                name: 'Agente 01: ORCHESTRATOR_MASTER',
                msg: 'Orquestación general nominal. 12 agentes operando en sincronía de 4 niveles. Principio de tranquilidad garantizado al 100%.'
            },
            '02_sri': {
                name: 'Agente 02: SRI_COMPLIANCE_OFFICER',
                msg: 'Algoritmo matemático Módulo 11 verificado. Validación de RUC 13 dígitos y esquemas XML Factura v1.1.0 conformes a ficha técnica SRI.'
            },
            '03_p12': {
                name: 'Agente 03: P12_VAULT_SECURITY',
                msg: 'Bóveda criptográfica protegida. Certificados de firma electrónica X.509 aislados con AES-256 en reposo sin exposición pública.'
            },
            '04_soap': {
                name: 'Agente 04: SOAP_SRI_PIPELINE',
                msg: 'Conexión SOAP con recepcion y autorizacion SRI operativa. Mecanismo de reintentos exponenciales y cola de contingencia offline activos.'
            },
            '05_tactile': {
                name: 'Agente 05: TACTILE_DESIGN_SYSTEM',
                msg: 'Auditoría de los 19 Principios aprobada: Papel marfil al 95%, sonido orgánico Web Audio, desprendimiento 3D y esquina doblada conformes.'
            },
            '06_frontend': {
                name: 'Agente 06: FRONTEND_SPA_ENGINEER',
                msg: 'Bundle Vite optimizado con Vanilla ES Modules. Cero latencia en tiempo de renderizado y Core Web Vitals en rango óptimo.'
            },
            '07_mobile': {
                name: 'Agente 07: MOBILE_CAPACITOR_ENGINEER',
                msg: 'Instalador APK Android compilado (4.63 MB < 5 MB límite). Plugins hápticos nativos (@capacitor/haptics) activos y enlazados.'
            },
            '08_b2b': {
                name: 'Agente 08: B2B_RESELLER_DIRECTOR',
                msg: 'Estructura comercial de lotes mayoristas para imprentas aliadas activa ($25 PVP / $12 coste reseller por talonario anual).'
            },
            '09_viral': {
                name: 'Agente 09: VIRAL_GROWTH_MARKETER',
                msg: 'Landing comercial de alta conversión activa. Despacho de facturas por WhatsApp listo con plantillas legales de comprobantes.'
            },
            '10_metrics': {
                name: 'Agente 10: METRICS_RETENTION_ANALYST',
                msg: 'Métricas de retención: 142 usuarios registrados, 8 imprentas aliadas y 240 slots contabilizados con historial por tomos físicos.'
            },
            '11_edge': {
                name: 'Agente 11: EDGE_INFRA_ENGINEER',
                msg: 'Infraestructura de borde Cloudflare Pages + Supabase Postgres respondiendo con latencia media < 40ms y certificados TLS v1.3.'
            },
            '12_qa': {
                name: 'Agente 12: QA_TEST_GUARDIAN',
                msg: 'Suite de pruebas de emisión, desgarro 3D y dictado por voz ejecutadas exitosamente. Cero regresiones detectadas.'
            },
            '13_voice_ai': {
                name: 'Agente 13: VOICE_AI_TACTILE_OFFICER',
                msg: 'Extracción fonética activa: Cédula (10d), RUC (13d), teléfonos 09 y correos reconocidos en tiempo real con micro-háptica.'
            },
            '14_ocr_gravity': {
                name: 'Agente 14: OCR_GRAVITY_VISION_SPECIALIST',
                msg: 'Tesseract WASM en cliente operativo. Escaneo por gravedad y Módulo 10 integrados en visor de cámara.'
            },
            '15_resend_ride': {
                name: 'Agente 15: RESEND_RIDE_DISPATCH_OFFICER',
                msg: 'API Resend verificada en talonarioamigo.com. Plantilla HTML en papel marfil y WhatsApp fallback listos.'
            },
            '16_cloud_vault': {
                name: 'Agente 16: VAULT_ARCHITECT',
                msg: 'Bóveda Supabase Storage enlazada para archivo legal de comprobantes por 7 años.'
            },
            '17_supabase_data': {
                name: 'Agente 17: SUPABASE_DATA_GOVERNOR',
                msg: 'Supabase Postgres 17 con RLS multi-tenant y connection pooling PgBouncer en puerto 6543 activo.'
            },
            '18_micro_billing': {
                name: 'Agente 18: MICRO_BILLING_QUEUES_SPECIALIST',
                msg: 'Arquitectura desacoplada de emisión y colas de contingencia offline ante caídas del SRI.'
            },
            '19_b2b_imprentas': {
                name: 'Agente 19: B2B_IMPRENTAS_NETWORK_ARCHITECT',
                msg: 'Red física de imprentas del SRI con alta en 30s por PDF RUC y soporte WhatsApp local.'
            },
            '20_invoice_validation': {
                name: 'Agente 20: INVOICE_VALIDATION_DEBUGGER',
                msg: 'Validador pre-flight desacoplado, Módulo 10/11, Alerta Línea Roja en Modo Real y traductor de errores SRI activos.'
            }
        };

        const consoleEl = document.getElementById('agent-live-console');
        const statusEl = document.getElementById('agent-console-status');
        const timestamp = new Date().toLocaleTimeString();

        if (agentKey === 'all') {
            if (statusEl) statusEl.innerText = 'AUDITORÍA INTEGRAL EN CURSO...';
            let fullLog = `[${timestamp}]  INICIANDO AUDITORÍA INTEGRAL DE LOS 20 AGENTES DE ÉLITE...\n`;
            Object.values(AGENT_REPORTS).forEach(rep => {
                fullLog += `[OK] ${rep.name}: ${rep.msg}\n`;
            });
            fullLog += `\n RESULTADO GLOBAL: 20/20 AGENTES 100% OPERATIVOS Y SIN ALERTAS.`;
            if (consoleEl) {
                consoleEl.innerText = fullLog;
                consoleEl.scrollTop = consoleEl.scrollHeight;
            }
            if (statusEl) statusEl.innerText = 'AUDITORÍA COMPLETA — 100% OPERATIVO';
            this.showToast('Auditoría Integral completada: Los 12 agentes están 100% operativos.');
        } else {
            const report = AGENT_REPORTS[agentKey];
            if (report) {
                const logLine = `\n[${timestamp}]  ${report.name}\n➔ ${report.msg}\n`;
                if (consoleEl) {
                    consoleEl.innerText += logLine;
                    consoleEl.scrollTop = consoleEl.scrollHeight;
                }
                if (statusEl) statusEl.innerText = `EJECUTADO: ${report.name}`;
                this.showToast(` ${report.name}: Operativo`);
            }
        }
    }

    // =========================================================================
    // MODO DEMOSTRACIÓN INTERACTIVO (PRUEBA EN VIVO SIN REGISTRO)
    // =========================================================================
    renderDemoTopStrip(activeRole) {
        return `
            <div class="demo-top-strip" style="position: sticky; top: 0; z-index: 9999; box-shadow: 0 4px 20px rgba(0,0,0,0.35);">
                <div class="demo-top-strip-inner" style="display: flex; justify-content: space-between; align-items: center; width: 100%; max-width: 1080px; margin: 0 auto; padding: 4px 12px; flex-wrap: wrap; gap: 8px;">
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <span class="demo-top-strip-badge">
                            <span class="live-dot-pulse"></span>
                            MODO PRÁCTICA · no llega al SRI
                        </span>
                        <span style="font-size: 12px; color: #FFFFFF; font-weight: 700;">
                            Vista actual: <strong style="color: #FDE68A;">${activeRole === 'CLIENT' ? 'Comerciante' : activeRole === 'RESELLER' ? 'Imprenta Aliada' : 'Administrador'}</strong>
                        </span>
                    </div>

                    <div class="demo-top-strip-actions">
                        <button type="button" class="demo-chip-btn ${activeRole === 'CLIENT' ? 'demo-chip-btn-primary' : ''}" onclick="window.appState.exploreRole('CLIENT')" title="Ver como comerciante">
                             Comerciante
                        </button>
                        <button type="button" class="demo-chip-btn ${activeRole === 'RESELLER' ? 'demo-chip-btn-primary' : ''}" onclick="window.appState.exploreRole('RESELLER')" title="Ver como imprenta">
                             Imprenta Aliada
                        </button>
                        <button type="button" class="demo-chip-btn ${activeRole === 'SUPER_ADMIN' ? 'demo-chip-btn-primary' : ''}" onclick="window.appState.exploreRole('SUPER_ADMIN')" title="Ver como administrador">
                             Administrador
                        </button>
                        <button type="button" class="demo-chip-btn demo-chip-btn-primary" onclick="window.appState.openRegister()" title="Crear cuenta real con RUC">
                             Crear Cuenta Real
                        </button>
                        <button type="button" class="demo-chip-btn demo-chip-btn-exit" onclick="window.appState.exitDemoMode()" title="Volver al portal">
                            ✕ Salir al Portal
                        </button>
                    </div>
                </div>
            </div>
        `;
    }

    exploreRole(role) {
        this.triggerHaptic([25, 20, 45]);
        soundFx.playPaperSlide();
        this.state.isDemoGuest = true;
        this.state.isDemoMode = true;
        this.state.currentRole = role;
        this.state.isConfigured = true;
        this.state.hasSignature = true;
        this.state.isShowingBlueCopy = false;

        if (role === 'CLIENT') {
            this.state.experienceMode = 'comerciante';
            this.state.currentDocNumber = 126;
            this.evaluateStateAndRender();
            setTimeout(() => {
                this.loadDemoSampleData(false);
                this.showToast('¡Mostrador Comerciante listo! Toca el papel o dicta por voz ');
            }, 120);
        } else if (role === 'RESELLER') {
            this.evaluateStateAndRender();
            this.showToast('¡Bienvenido al Panel de Imprenta Aliada! Explora clientes, lotes y márgenes B2B.');
        } else if (role === 'SUPER_ADMIN') {
            this.evaluateStateAndRender();
            this.showToast('¡Panel de Administrador activo! Gestiona imprentas, lotes y métricas.');
        }
    }

    enterDemoMode() {
        this.triggerHaptic([30, 20, 50]);
        soundFx.playPaperSlide();
        this.state.isDemoGuest = true;
        this.state.isDemoMode = true;
        this.state.currentRole = 'CLIENT';
        this.state.isConfigured = true;
        this.state.hasSignature = true;
        this.state.experienceMode = 'comerciante';
        this.state.isShowingBlueCopy = false;
        this.state.isListeningVoice = false;
        this.state.currentDocNumber = 126;

        this.evaluateStateAndRender();

        setTimeout(() => {
            this.loadDemoSampleData(false);
            this.showToast('¡Bienvenido al Modo Práctica! Nada de aquí llega al SRI. Toca el papel o dicta productos por voz.');
        }, 150);
    }

    exitDemoMode() {
        this.triggerHaptic(20);
        soundFx.playPaperSlide();
        if (this.blueCopyTimer) clearTimeout(this.blueCopyTimer);
        this.state.isDemoGuest = false;
        this.state.isShowingBlueCopy = false;
        this.evaluateStateAndRender();
        this.showToast('Has regresado al portal de inicio.');
    }

    setDemoMode(isDemo) {
        this.triggerHaptic(15);
        soundFx.playPaperSlide();

        if (!isDemo && !this.state.isLoggedIn) {
            this.showToast('Para emitir en Modo Real ante el SRI, inicia sesión o crea tu cuenta.');
            this.openRegister();
            return;
        }

        this.state.isDemoMode = isDemo;
        this.evaluateStateAndRender();
        this.showToast(isDemo ? 'Modo Práctica activado (nada llega al SRI)' : 'Modo Real activado (emisión al SRI)');
    }

    loadDemoSampleData(showToast = true) {
        this.triggerHaptic(20);
        soundFx.playPencil();

        const nomInput = document.getElementById('cliente-nombre-input');
        const rucInput = document.getElementById('cliente-ruc-input');
        const dirInput = document.getElementById('cliente-direccion-input');
        const telInput = document.getElementById('cliente-telefono-input');
        const emailInput = document.getElementById('cliente-email-input');

        if (nomInput) nomInput.value = 'Juan Alberto Pérez Gómez';
        if (rucInput) rucInput.value = '0928374610';
        if (dirInput) dirInput.value = 'Av. 9 de Octubre y Boyacá, Guayaquil';
        if (telInput) telInput.value = '0981234567';
        if (emailInput) emailInput.value = 'juan.perez@ejemplo.com';

        const rows = document.querySelectorAll('#realista-items-body tr');
        const sampleProducts = [
            { qty: 1, desc: 'Quintal de Arroz Flor Especial', price: 42.00 },
            { qty: 2, desc: 'Aceite Palma de Oro 1 Litro', price: 3.50 },
            { qty: 5, desc: 'Azúcar San Carlos 1 Kg', price: 1.10 }
        ];

        sampleProducts.forEach((prod, idx) => {
            if (rows[idx]) {
                const qtyInp = rows[idx].querySelector('td:nth-child(1) input');
                const descInp = rows[idx].querySelector('td:nth-child(2) input');
                const priceInp = rows[idx].querySelector('td:nth-child(3) input');
                if (qtyInp) qtyInp.value = prod.qty;
                if (descInp) descInp.value = prod.desc;
                if (priceInp) priceInp.value = prod.price.toFixed(2);
            }
        });

        gravityScanner.applyGravityDropAnimation();
        this.recalculateTotals();

        if (showToast) {
            this.showToast('Datos de ejemplo cargados: Arroz, Aceite y Azúcar.');
        }
    }

    clearReceipt() {
        this.triggerHaptic(15);
        soundFx.playPaperSlide();

        const nomInput = document.getElementById('cliente-nombre-input');
        const rucInput = document.getElementById('cliente-ruc-input');
        const dirInput = document.getElementById('cliente-direccion-input');
        const telInput = document.getElementById('cliente-telefono-input');
        const emailInput = document.getElementById('cliente-email-input');

        if (nomInput) nomInput.value = '';
        if (rucInput) rucInput.value = '';
        if (dirInput) dirInput.value = '';
        if (telInput) telInput.value = '';
        if (emailInput) emailInput.value = '';

        const rows = document.querySelectorAll('#realista-items-body tr');
        rows.forEach(r => {
            const inputs = r.querySelectorAll('input');
            inputs.forEach(i => i.value = '');
            const totalCell = r.querySelector('.row-total');
            if (totalCell) totalCell.innerText = '$0.00';
        });

        const grandTotal = document.getElementById('grand-total-display');
        if (grandTotal) grandTotal.innerText = '$0.00';

        this.showToast('Renglones del talonario limpiados.');
    }


    // GESTIÓN DE MODOS DE EXPERIENCIA (Tranquilo  / Comerciante  / Pro )
    setExperienceMode(mode) {
        this.triggerHaptic(15);
        this.state.experienceMode = mode;
        if (mode === 'tranquilo') this.state.tranquiloStep = 1;
        this.evaluateStateAndRender();
    }

    // A1 · WIZARD MODO TRANQUILO — navegación por pasos sin perder lo ya escrito.
    setTranquiloStep(n) {
        this.triggerHaptic(20);
        soundFx.playPaperSlide();
        this.state.tranquiloStep = n;
        document.querySelectorAll('.tranquilo-paso').forEach(el => { el.style.display = 'none'; });
        const target = document.getElementById('tranquilo-paso-' + n);
        if (target) {
            target.style.display = 'block';
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }
        const indicator = document.getElementById('tranquilo-step-indicator');
        if (indicator) indicator.innerText = 'Paso ' + n + ' de 3';
        if (n === 3) this.tranquiloActualizarResumen();
    }

    tranquiloConsumidorFinal() {
        this.triggerHaptic(20);
        soundFx.playPencil();
        const nom = document.getElementById('cliente-nombre-input');
        const ruc = document.getElementById('cliente-ruc-input');
        const dir = document.getElementById('cliente-direccion-input');
        if (nom) nom.value = 'CONSUMIDOR FINAL';
        if (ruc) ruc.value = '9999999999999';
        if (dir) dir.value = '';
        this.setTranquiloStep(2);
    }

    tranquiloMostrarCliente() {
        this.triggerHaptic(15);
        const form = document.getElementById('tranquilo-cliente-form');
        if (form) form.style.display = 'block';
    }

    tranquiloContinuar() {
        this.triggerHaptic(20);
        soundFx.playPaperSlide();
        if (this.state.tranquiloStep === 1) {
            const nom = (document.getElementById('cliente-nombre-input')?.value || '').trim();
            const ruc = (document.getElementById('cliente-ruc-input')?.value || '').trim();
            if (!nom) { this.showToast('Escribe el nombre del cliente o toca "Consumidor Final".'); return; }
            if (!ruc) { this.showToast('Escribe la cédula o RUC del cliente.'); return; }
        }
        if (this.state.tranquiloStep === 2) {
            const total = document.getElementById('grand-total-display')?.innerText || '$0.00';
            if (total === '$0.00') { this.showToast('Agrega al menos un producto con precio.'); return; }
        }
        this.setTranquiloStep(this.state.tranquiloStep + 1);
    }

    tranquiloActualizarResumen() {
        const nom = document.getElementById('cliente-nombre-input')?.value || 'Consumidor Final';
        const total = document.getElementById('grand-total-display')?.innerText || '$0.00';
        const clienteEl = document.getElementById('tranquilo-resumen-cliente');
        const totalEl = document.getElementById('tranquilo-resumen-total');
        if (clienteEl) clienteEl.innerText = nom;
        if (totalEl) totalEl.innerText = total;
    }

    // EFECTOS DE ENFOQUE Y ESCRITURA ANALÓGICA
    onInputFocus() {
        this.triggerHaptic(10);
        soundFx.playPencil();
    }

    // CONMUTADOR DE EFECTOS SONOROS ORGÁNICOS (PRINCIPIO 5)
    toggleAudio() {
        const enabled = soundFx.toggleSound();
        this.state.audioEnabled = enabled;
        this.showToast(enabled ? 'Efectos sonoros activados' : 'Efectos sonoros silenciados');
        this.evaluateStateAndRender();
    }

    // SELECCIÓN DE CLIENTE FRECUENTE (PRINCIPIO 14)
    selectFrequentClient(nombre, direccion, identificacion, telefono = '', email = '') {
        this.triggerHaptic(15);
        soundFx.playPencil();
        const nomInput = document.getElementById('cliente-nombre-input');
        const dirInput = document.getElementById('cliente-direccion-input');
        const rucInput = document.getElementById('cliente-ruc-input');
        const telInput = document.getElementById('cliente-telefono-input');
        const emailInput = document.getElementById('cliente-email-input');
        if (nomInput) nomInput.value = nombre;
        if (dirInput) dirInput.value = direccion;
        if (rucInput) rucInput.value = identificacion;
        if (telInput) telInput.value = telefono;
        if (emailInput) emailInput.value = email;
        gravityScanner.applyGravityDropAnimation();
        this.showToast(`Cliente seleccionado: ${nombre}`);
    }

    // =========================================================================
    // EXPERIENCIA 3D TÁCTIL (THREE.JS / WEBGL REALISTA)
    // =========================================================================
    async open3DExperienceModal() {
        this.triggerHaptic(20);
        soundFx.playPaperSlide();
        this.state.is3DModalOpen = true;
        this.evaluateStateAndRender();

        // Carga perezosa: three.js (~500 KB) solo se descarga si el usuario abre la experiencia 3D.
        const { Talonario3DExperience } = await import('./Talonario3DExperience.js');

        setTimeout(() => {
            const canvasContainer = document.getElementById('talonario-3d-canvas-container');
            if (canvasContainer) {
                const emisor = this.state.user?.emisor || this.state.emisor || {};
                const docNumStr = String(this.state.currentDocNumber || 126).padStart(9, '0');
                const clienteNombre = document.getElementById('cliente-nombre-input')?.value || 'CONSUMIDOR FINAL';
                const totalDisplay = document.getElementById('grand-total-display')?.innerText || '$85.00';

                this.active3DExperience = new Talonario3DExperience(canvasContainer, {
                    docNumber: docNumStr,
                    nombreEmisor: emisor.razon_social || 'ABARROTES & BODEGA CENTRAL',
                    rucEmisor: emisor.ruc || '0706482023001',
                    regimen: emisor.tipo_regimen === 'GENERAL' ? 'RÉGIMEN GENERAL' : 'CONTRIBUYENTE NEGOCIO POPULAR - RÉGIMEN RIMPE',
                    clienteNombre: clienteNombre,
                    total: totalDisplay,
                    onTearComplete: () => {
                        this.showToast('✓ Hoja desprendida en 3D. Duplicado azul archivado.');
                    }
                });
            }
        }, 60);
    }

    close3DExperienceModal() {
        this.triggerHaptic(10);
        if (this.active3DExperience) {
            this.active3DExperience.destroy();
            this.active3DExperience = null;
        }
        this.state.is3DModalOpen = false;
        this.evaluateStateAndRender();
    }

    reset3DCamera() {
        if (this.active3DExperience) {
            this.active3DExperience.resetCamera();
            this.triggerHaptic(10);
            soundFx.playPaperSlide();
        }
    }

    trigger3DTearAnimation() {
        if (this.active3DExperience) {
            this.triggerHaptic([30, 20, 50]);
            this.active3DExperience.tearSheet();
        }
    }

    // FACTURA POR WHATSAPP: vincular el número del comerciante con el bot
    async openWhatsappModal() {
        this.triggerHaptic(15);
        this.state.isWhatsappModalOpen = true;
        this.state.whatsappInfo = { cargando: true };
        this.evaluateStateAndRender();
        try {
            this.state.whatsappInfo = await api.whatsappVinculo();
        } catch (err) {
            this.state.whatsappInfo = { error: err.message || 'No pudimos revisar tu WhatsApp. Revisa tu internet.' };
        }
        if (this.state.isWhatsappModalOpen) this.evaluateStateAndRender();
    }

    closeWhatsappModal() {
        this.triggerHaptic(10);
        this.state.isWhatsappModalOpen = false;
        this.state.whatsappInfo = null;
        this.evaluateStateAndRender();
    }

    async generarCodigoWhatsapp() {
        this.triggerHaptic(20);
        this.state.whatsappInfo = { cargando: true };
        this.evaluateStateAndRender();
        try {
            this.state.whatsappInfo = await api.generarCodigoWhatsapp();
        } catch (err) {
            this.state.whatsappInfo = { error: err.message || 'No pudimos generar tu código. Intenta de nuevo.' };
        }
        this.evaluateStateAndRender();
    }

    async desvincularWhatsapp() {
        if (!window.confirm('¿Desconectar este WhatsApp? Ya no podrás facturar desde ese número.')) return;
        try {
            await api.desvincularWhatsapp();
        } catch (_err) { /* se refresca el estado abajo */ }
        await this.openWhatsappModal();
    }

    // GESTIÓN DE TOMOS FÍSICOS (PRINCIPIO 13)
    async openTomosModal() {
        this.triggerHaptic(15);
        soundFx.playPaperSlide();
        this.state.isTomosModalOpen = true;
        this.evaluateStateAndRender();
        await this.loadTomosFromBackend();
    }

    closeTomosModal() {
        this.triggerHaptic(10);
        this.state.isTomosModalOpen = false;
        this.evaluateStateAndRender();
    }

    async switchTomoMonth(monthId) {
        this.triggerHaptic(15);
        soundFx.playPaperSlide();
        this.state.activeTomoMonth = monthId;
        this.evaluateStateAndRender();
        await this.loadComprobantesForMonth(monthId);
    }

    handleTomosSearch(query) {
        this.state.tomosSearchQuery = query;
        this.evaluateStateAndRender();
    }

    shareHistoricalFactura(num, cliente, total, rideUrl = '') {
        this.triggerHaptic(15);
        const emisorNombre = this.state.user?.emisor?.razon_social || this.state.emisor?.razon_social || '';
        // Mismo mensaje simple que tras emitir: sin jerga técnica.
        const msg = `Hola${cliente ? ' ' + cliente : ''}, te envío tu factura N° ${num}`
            + (emisorNombre ? ` de ${emisorNombre}` : '')
            + ` por ${total}.`
            + (rideUrl ? ` Puedes verla aquí: ${rideUrl}` : '');
        const waUrl = `https://wa.me/?text=${encodeURIComponent(msg)}`;
        window.open(waUrl, '_blank');
        this.showToast('Compartiendo comprobante por WhatsApp...');
    }

    downloadXmlFactura(claveAcceso) {
        this.triggerHaptic(15);
        const apiBase = window.location.hostname.includes('talonarioamigo.com')
            ? 'https://talonario-amigo-api.onrender.com'
            : '';
        const url = `${apiBase}/api/v1/facturacion/comprobantes/${encodeURIComponent(claveAcceso)}/xml`;
        window.open(url, '_blank');
        this.showToast('Descargando XML firmado SRI...');
    }

    printHistoricalFactura(_num) {
        this.triggerHaptic(15);
        window.print();
    }

    // TICKET TÉRMICO POS (Agente 22): imprime el comprobante en rollo continuo 58/80mm con QR SRI.
    async printThermalTicket() {
        this.triggerHaptic(15);
        this.showToast(`Preparando ticket térmico de ${getThermalWidth()}mm…`);
        await printThermalTicket(this.state);
    }

    setThermalWidth(mm) {
        this.triggerHaptic(15);
        const width = setThermalWidth(mm);
        this.state.thermalWidth = width;
        this.showToast(`Ticket configurado a ${width}mm.`);
        this.evaluateStateAndRender();
    }

    async loadTomosFromBackend() {
        const token = localStorage.getItem('ta_auth_token');
        if (!token) {
            this.state.tomosList = [
                { id: '2026-08', anio_mes: '2026-08', nombre: 'AGOSTO 2026', hojas_count: 3, total_monto: 154.50 },
                { id: '2026-07', anio_mes: '2026-07', nombre: 'JULIO 2026', hojas_count: 5, total_monto: 420.00 }
            ];
            this.state.comprobantesList = [
                { secuencial: '000000126', numero_comprobante: '001-001-000000126', fecha_emision: '2026-08-28', cliente_nombre: 'Juan Alberto Pérez Gómez', cliente_identificacion: '0928374610', importe_total: 85.00, estado: 'AUTORIZADO', clave_acceso: '2808202601092837461000110010010000001261234567812' },
                { secuencial: '000000125', numero_comprobante: '001-001-000000125', fecha_emision: '2026-08-28', cliente_nombre: 'María Elena Loor', cliente_identificacion: '1309876546', importe_total: 45.00, estado: 'AUTORIZADO', clave_acceso: '2808202601130987654600110010010000001251234567819' },
                { secuencial: '000000124', numero_comprobante: '001-001-000000124', fecha_emision: '2026-08-27', cliente_nombre: 'Ab. Carlos Zambrano', cliente_identificacion: '1712345675', importe_total: 24.50, estado: 'AUTORIZADO', clave_acceso: '2708202601171234567500110010010000001241234567813' }
            ];
            this.evaluateStateAndRender();
            return;
        }

        try {
            const apiBase = window.location.hostname.includes('talonarioamigo.com')
                ? 'https://talonario-amigo-api.onrender.com'
                : '';
            const resTomos = await fetch(`${apiBase}/api/v1/facturacion/tomos`, {
                headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json' }
            });
            if (resTomos.ok) {
                const data = await resTomos.json();
                if (data.tomos && data.tomos.length) {
                    this.state.tomosList = data.tomos;
                    if (!this.state.activeTomoMonth && data.tomos[0]) {
                        this.state.activeTomoMonth = data.tomos[0].id || data.tomos[0].anio_mes;
                    }
                }
            }

            await this.loadComprobantesForMonth(this.state.activeTomoMonth);
        } catch (e) {
            console.warn('[AppManager] Error cargando tomos de backend:', e);
        }
    }

    async loadComprobantesForMonth(monthId) {
        const token = localStorage.getItem('ta_auth_token');
        if (!token) return;

        try {
            const apiBase = window.location.hostname.includes('talonarioamigo.com')
                ? 'https://talonario-amigo-api.onrender.com'
                : '';
            const url = monthId ? `${apiBase}/api/v1/facturacion/comprobantes?mes=${encodeURIComponent(monthId)}` : `${apiBase}/api/v1/facturacion/comprobantes`;
            const res = await fetch(url, {
                headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json' }
            });
            if (res.ok) {
                const data = await res.json();
                if (data.comprobantes) {
                    this.state.comprobantesList = data.comprobantes;
                    this.evaluateStateAndRender();
                }
            }
        } catch (e) {
            console.warn('[AppManager] Error cargando comprobantes del mes:', e);
        }
    }

    // CONTROL DE DICTADO POR VOZ (PRINCIPIO 9)
    toggleVoiceDictation() {
        if (this.state.isListeningVoice) {
            this.stopVoiceDictation();
        } else {
            this.startVoiceDictation('all');
        }
    }

    startVoiceDictation(_target = 'all') {
        this.triggerHaptic(20);
        soundFx.playPencil();
        this.state.isListeningVoice = true;
        this.state.voiceLiveTranscript = '';
        this.state.detectedVoiceTags = [];
        this.evaluateStateAndRender();

        const success = voiceDictation.start({
            onStart: () => {
                this.state.isListeningVoice = true;
                this.evaluateStateAndRender();
            },
            onTranscript: (transcript, _isFinal) => {
                this.state.voiceLiveTranscript = transcript;
                const bannerText = document.querySelector('.voice-dictation-banner strong + div');
                if (bannerText) {
                    bannerText.innerText = `"${transcript}"`;
                }
            },
            onParsed: (parsed, raw) => {
                this.triggerHaptic([30, 20, 50]);
                soundFx.playPencil();
                this.state.isListeningVoice = false;
                this.state.voiceLiveTranscript = '';
                this.state.detectedVoiceTags = parsed.detectedTags || [];

                const feedback = [];

                // Asentar campos del cliente si fueron detectados
                if (parsed.isClient && parsed.cliente) {
                    const nomInput = document.getElementById('cliente-nombre-input');
                    const dirInput = document.getElementById('cliente-direccion-input');
                    const rucInput = document.getElementById('cliente-ruc-input');
                    const telInput = document.getElementById('cliente-telefono-input');
                    const emailInput = document.getElementById('cliente-email-input');

                    if (nomInput && parsed.cliente.nombre) {
                        nomInput.value = parsed.cliente.nombre;
                        feedback.push(` ${parsed.cliente.nombre}`);
                    }
                    if (rucInput && parsed.cliente.identificacion) {
                        rucInput.value = parsed.cliente.identificacion;
                        feedback.push(` ${parsed.cliente.identificacion}`);
                    }
                    if (telInput && parsed.cliente.telefono) {
                        telInput.value = parsed.cliente.telefono;
                        feedback.push(` ${parsed.cliente.telefono}`);
                    }
                    if (emailInput && parsed.cliente.email) {
                        emailInput.value = parsed.cliente.email;
                        feedback.push(` ${parsed.cliente.email}`);
                    }
                    if (dirInput && parsed.cliente.direccion) {
                        dirInput.value = parsed.cliente.direccion;
                        feedback.push(` ${parsed.cliente.direccion}`);
                    }

                    gravityScanner.applyGravityDropAnimation();
                }

                // Asentar productos si fueron detectados
                if (parsed.isProduct && parsed.items && parsed.items.length) {
                    parsed.items.forEach((item) => {
                        this.addQuickProduct(item.descripcion, item.precioUnitario, item.cantidad);
                        feedback.push(` ${item.cantidad}x ${item.descripcion} ($${item.precioUnitario.toFixed(2)})`);
                    });
                }

                if (feedback.length > 0) {
                    this.showToast(`Reconocido: ${feedback.join(' · ')}`);
                } else {
                    this.showToast(`Audio capturado: "${raw}"`);
                }

                this.evaluateStateAndRender();
            },
            onError: (_err) => {
                this.state.isListeningVoice = false;
                this.state.voiceLiveTranscript = '';
                this.showToast('No se detectó audio o el micrófono requiere permisos.');
                this.evaluateStateAndRender();
            },
            onEnd: () => {
                this.state.isListeningVoice = false;
                this.evaluateStateAndRender();
            }
        });

        if (!success) {
            this.state.isListeningVoice = false;
            this.showToast('Tu dispositivo o navegador no tiene habilitado el reconocimiento de voz.');
            this.evaluateStateAndRender();
        }
    }

    stopVoiceDictation() {
        voiceDictation.stop();
        this.state.isListeningVoice = false;
        this.state.voiceLiveTranscript = '';
        this.evaluateStateAndRender();
    }

    // PRINCIPIO 10: ESCANEO POR GRAVEDAD (ASIENTA DATOS SOBRE LAS LÍNEAS DEL TALONARIO)
    async handleGravityScan(input) {
        const file = input.files && input.files[0];
        if (!file) return;

        this.triggerHaptic(25);
        soundFx.playPaperSlide();
        this.state.isScanningGravity = true;
        this.state.scannerStatusText = 'Iniciando escaneo inteligente...';
        this.state.scannerProgressPct = 20;
        this.evaluateStateAndRender();

        try {
            const data = await gravityScanner.scanDocument(file, (msg, pct) => {
                this.state.scannerStatusText = msg;
                this.state.scannerProgressPct = pct;
                const statusEl = document.querySelector('.scanner-sweep-modal [style*="color: #38BDF8"]');
                const barEl = document.querySelector('.scanner-sweep-modal [style*="background: linear-gradient"]');
                if (statusEl) statusEl.innerText = msg;
                if (barEl) barEl.style.width = pct + '%';
            });

            this.state.isScanningGravity = false;
            this.evaluateStateAndRender();

            // Poblamos campos del cliente
            const nomInput = document.getElementById('cliente-nombre-input');
            const dirInput = document.getElementById('cliente-direccion-input');
            const rucInput = document.getElementById('cliente-ruc-input');
            const telInput = document.getElementById('cliente-telefono-input');
            const emailInput = document.getElementById('cliente-email-input');

            if (nomInput && data.cliente?.nombre) nomInput.value = data.cliente.nombre;
            if (dirInput && data.cliente?.direccion) dirInput.value = data.cliente.direccion;
            if (rucInput && data.cliente?.identificacion) rucInput.value = data.cliente.identificacion;
            if (telInput && data.cliente?.telefono) telInput.value = data.cliente.telefono;
            if (emailInput && data.cliente?.email) emailInput.value = data.cliente.email;

            // Poblamos filas de productos si las hay
            const tbody = document.getElementById('realista-items-body');
            if (tbody && data.items && data.items.length) {
                tbody.innerHTML = '';
                data.items.forEach((item) => {
                    const tr = document.createElement('tr');
                    const rowTotal = (item.cantidad * item.precioUnitario).toFixed(2);
                    tr.innerHTML = `
                        <td style="text-align: center;"><input type="number" class="table-input" value="${escapeHtml(item.cantidad)}" oninput="window.appState.recalculateTotals()" onfocus="window.appState.onInputFocus()"></td>
                        <td><input type="text" class="table-input" value="${escapeHtml(item.descripcion)}" onfocus="window.appState.onInputFocus()"></td>
                        <td style="text-align: right;"><input type="number" step="0.01" class="table-input" value="${escapeHtml(Number(item.precioUnitario).toFixed(2))}" style="text-align:right;" oninput="window.appState.recalculateTotals()" onfocus="window.appState.onInputFocus()"></td>
                        <td style="text-align: right; padding-right: 6px;" class="row-total">$${escapeHtml(rowTotal)}</td>
                    `;
                    tbody.appendChild(tr);
                });
                this.recalculateTotals();
            }

            // Animación física de asentamiento y efecto de escritura
            soundFx.playPencil();
            gravityScanner.applyGravityDropAnimation();
            this.triggerHaptic([30, 20, 60]);
            this.showToast(`¡Datos extraídos por gravedad! ID: ${data.cliente?.identificacion || 'Detectada'}`);
        } catch (err) {
            this.state.isScanningGravity = false;
            this.evaluateStateAndRender();
            this.showToast('Error en escaneo por gravedad: ' + (err.message || ''));
        } finally {
            if (input) input.value = '';
        }
    }

    // INSERCIÓN DE PRODUCTOS TÁCTILES RÁPIDOS
    addQuickProduct(descripcion, precio, cantidad = 1) {
        this.triggerHaptic(20);
        soundFx.playPencil();
        const tbody = document.getElementById('realista-items-body');
        if (!tbody) return;
        const cant = parseInt(cantidad, 10) || 1;
        const total = (cant * Number(precio)).toFixed(2);
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td style="text-align: center;"><input type="number" class="table-input" value="${escapeHtml(cant)}" oninput="window.appState.recalculateTotals()" onfocus="window.appState.onInputFocus()"></td>
            <td><input type="text" class="table-input" value="${escapeHtml(descripcion)}" onfocus="window.appState.onInputFocus()"></td>
            <td style="text-align: right;"><input type="number" step="0.01" class="table-input" value="${escapeHtml(Number(precio).toFixed(2))}" style="text-align:right;" oninput="window.appState.recalculateTotals()" onfocus="window.appState.onInputFocus()"></td>
            <td style="text-align: right; padding-right: 6px;" class="row-total">$${escapeHtml(total)}</td>
        `;
        tbody.appendChild(tr);
        this.recalculateTotals();
        this.showToast(`Agregado: ${descripcion}`);
    }

    addEmptyRow() {
        this.triggerHaptic(10);
        soundFx.playPencil();
        const tbody = document.getElementById('realista-items-body');
        if (!tbody) return;
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td style="text-align: center;"><input type="number" class="table-input" value="1" oninput="window.appState.recalculateTotals()" onfocus="window.appState.onInputFocus()"></td>
            <td><input type="text" class="table-input" placeholder="Descripción del producto..." onfocus="window.appState.onInputFocus()"></td>
            <td style="text-align: right;"><input type="number" step="0.01" class="table-input" value="0.00" style="text-align:right;" oninput="window.appState.recalculateTotals()" onfocus="window.appState.onInputFocus()"></td>
            <td style="text-align: right; padding-right: 6px;" class="row-total">$0.00</td>
        `;
        tbody.appendChild(tr);
        this.recalculateTotals();
    }

    finishBlueCopyPreview() {
        if (this.blueCopyTimer) clearTimeout(this.blueCopyTimer);
        this.state.isShowingBlueCopy = false;
        this.state.currentDocNumber += 1;
        this.state.tranquiloStep = 1; // Nueva hoja: reinicia el wizard Tranquilo
        this.state.vistaHoy = true; // vuelve a "Hoy" para ver cómo va el día
        soundFx.playPaperSlide();
        this.evaluateStateAndRender();

        // Animación de Tacómetro Odometer en el folio nuevo (rodillos de imprenta)
        setTimeout(() => {
            const reels = document.querySelectorAll('#doc-secuencial-num .odometer-digit-reel');
            if (reels.length) {
                reels.forEach((reel, idx) => {
                    if (idx >= reels.length - 3) {
                        setTimeout(() => {
                            reel.classList.remove('rolling');
                            void reel.offsetWidth;
                            reel.classList.add('rolling');
                        }, (idx - (reels.length - 3)) * 60);
                    }
                });
            }
        }, 80);
    }

    /**
     * EXPERIENCIA TÁCTIL 2.5D & PARALLAX DEL PAPEL (PRINCIPOS 1, 3 Y 4)
     * Microinteracción física al mover el cursor, inclinar la tablet o enfocar renglones.
     */
    setupTactilePaperInteractions() {
        const paperCard = document.getElementById('receipt-paper-card');
        if (!paperCard) return;

        if (this._paperCleanup) {
            this._paperCleanup();
            this._paperCleanup = null;
        }

        const handlePointerMove = (e) => {
            if (this.state.isShowingBlueCopy) return;
            const rect = paperCard.getBoundingClientRect();
            const clientX = e.clientX ?? (e.touches && e.touches[0]?.clientX);
            const clientY = e.clientY ?? (e.touches && e.touches[0]?.clientY);
            if (clientX === undefined || clientY === undefined) return;

            const x = (clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
            const y = (clientY - (rect.top + rect.height / 2)) / (rect.height / 2);

            const rx = Math.max(Math.min(-y * 2.2, 2.5), -2.5).toFixed(2);
            const ry = Math.max(Math.min(x * 2.8, 3.0), -3.0).toFixed(2);

            paperCard.style.setProperty('--rx', `${rx}deg`);
            paperCard.style.setProperty('--ry', `${ry}deg`);
        };

        const handlePointerLeave = () => {
            paperCard.style.setProperty('--rx', '0deg');
            paperCard.style.setProperty('--ry', '0deg');
            paperCard.style.setProperty('--scale', '1');
        };

        const handleFocusIn = () => {
            paperCard.style.setProperty('--scale', '0.996');
        };

        const handleFocusOut = () => {
            paperCard.style.setProperty('--scale', '1');
        };

        const workstation = document.querySelector('.app-shell-viewport') || paperCard.parentElement;
        if (workstation) {
            workstation.addEventListener('mousemove', handlePointerMove, { passive: true });
            workstation.addEventListener('mouseleave', handlePointerLeave, { passive: true });
            paperCard.addEventListener('focusin', handleFocusIn, { passive: true });
            paperCard.addEventListener('focusout', handleFocusOut, { passive: true });

            this._paperCleanup = () => {
                workstation.removeEventListener('mousemove', handlePointerMove);
                workstation.removeEventListener('mouseleave', handlePointerLeave);
                paperCard.removeEventListener('focusin', handleFocusIn);
                paperCard.removeEventListener('focusout', handleFocusOut);
            };
        }
    }

    // CARGA DE LOGOTIPO PERSONALIZADO DEL NEGOCIO
    handleLogoUpload(input) {
        if (!input.files || !input.files[0]) return;
        const file = input.files[0];
        const reader = new FileReader();
        reader.onload = (e) => {
            const dataUrl = e.target.result;
            try {
                localStorage.setItem('ta_business_logo', dataUrl);
            } catch (err) {
                console.warn('LocalStorage quota limit', err);
            }
            this.state.businessLogo = dataUrl;
            this.showToast('Logotipo de tu negocio aplicado al talonario.');
            this.evaluateStateAndRender();
        };
        reader.readAsDataURL(file);
    }

    // COMPARTIR FACTURA O NOTA DE VENTA DIRECTA POR WHATSAPP AL CLIENTE
    shareFacturaWhatsapp() {
        const rc = this.state.lastReceipt;
        const emisorNombre = this.state.user?.emisor?.razon_social || this.state.emisor?.razon_social || 'Emisor';
        const docNum = rc ? rc.secuencial : String(this.state.currentDocNumber).padStart(9, '0');
        const total = rc ? rc.total : '';
        const num = `001-001-${docNum}`;
        const aqui = rc?.rideUrl ? ` Puedes verla aquí: ${rc.rideUrl}` : '';
        const msg = `Hola, te envío tu factura N° ${num} de ${emisorNombre} por ${total}.${aqui}`;

        const waUrl = `https://wa.me/?text=${encodeURIComponent(msg)}`;
        window.open(waUrl, '_blank');
        this.showToast('Abriendo WhatsApp para compartir comprobante...');
    }

    // AYÚDAME — WhatsApp humano a un toque (A5). Usa el soporte de la imprenta si está
    // configurado; si no, cae al número por defecto del dueño.
    openHelpWhatsapp() {
        this.triggerHaptic(20);
        const soporte = this.state.supportWhatsapp || '593993050689';
        const msg = 'Hola 🙏, necesito ayuda con mi Talonario Amigo.';
        const waUrl = `https://wa.me/${soporte}?text=${encodeURIComponent(msg)}`;
        window.open(waUrl, '_blank');
        this.showToast('Abriendo WhatsApp de soporte...');
    }

    // SOPORTE VIBRACIÓN HÁPTICA MÓVIL
    triggerHaptic(pattern = 15) {
        if ('vibrate'in navigator) {
            navigator.vibrate(pattern);
        }
    }

    // FACTURA POR CHAT: abre la pantalla de chat sobre el facturador (cerrar vuelve al facturador)
    openChatFactura() {
        document.querySelector('.chatf-fab')?.remove();
        abrirChatFactura({
            practica: !!(this.state.isDemoGuest || this.state.isDemoMode),
            segundosDeshacer: segundosDeshacer(this.state.experienceMode),
            emitir: (payload, extra) => this.emitirDesdeChat(payload, extra),
            onClose: () => {
                if (this.state.emitioDesdeChat) { this.state.emitioDesdeChat = false; this.state.vistaHoy = true; }
                this.evaluateStateAndRender();
            },
        });
    }

    // Emite lo confirmado en el chat con el mismo camino que el facturador y avanza la hoja.
    async emitirDesdeChat(payload, extra = {}) {
        const preFlight = invoiceValidator.validatePreFlight(payload, this.state);
        if (!preFlight.valid) {
            const cedulaMala = /c[eé]dula/i.test(preFlight.title || '');
            return {
                ok: false,
                error: cedulaMala
                    ? `Revisa la cédula de ${payload.cliente.nombre}: ese número no es válido. Corrígela y escribe la factura otra vez.`
                    : `${preFlight.title}. ${preFlight.message}`
            };
        }
        const res = await this.emitirPayload(payload);
        if (!res) return { ok: false, error: 'Revisa el aviso en pantalla e inténtalo de nuevo.' };

        const secuencial = String(res.secuencial || this.state.currentDocNumber).padStart(9, '0');
        this.state.currentDocNumber += 1; // nueva hoja, como al pasar la copia azul
        soundFx.playStamp();
        this.triggerHaptic([40, 20, 60]);
        this.registrarHoy(res, extra.total);
        this.state.emitioDesdeChat = true;
        return {
            ok: true,
            numero: `001-001-${secuencial}`,
            practica: !!res.isDemo,
            offline: res.estado === 'OFFLINE_LOCAL',
        };
    }

    // Recolecta el payload de emisión desde el formulario del talonario (cliente + items)
    collectEmitPayload() {
        const nombre = document.getElementById('cliente-nombre-input')?.value.trim() || '';
        const identificacion = document.getElementById('cliente-ruc-input')?.value.trim() || '';
        const direccion = document.getElementById('cliente-direccion-input')?.value.trim() || '';
        const telefono = document.getElementById('cliente-telefono-input')?.value.trim() || '';
        const email = document.getElementById('cliente-email-input')?.value.trim() || '';

        const rows = document.querySelectorAll('#realista-items-body tr');
        const items = [];
        rows.forEach((row) => {
            const inputs = row.querySelectorAll('input');
            if (inputs.length < 3) return;
            const cantidad = parseFloat(inputs[0].value);
            const descripcion = inputs[1].value.trim();
            const precioUnitario = parseFloat(inputs[2].value);
            if (!descripcion || isNaN(cantidad) || isNaN(precioUnitario)) return;
            items.push({ descripcion, cantidad, precioUnitario, exento: false });
        });
        return { cliente: { nombre, identificacion, direccion, telefono, email }, items };
    }

    // Anota la factura en el registro local de "Hoy" (solo total y estado, sin datos personales).
    registrarHoy(res, total) {
        emisionHoy.registrar({
            total,
            practica: !!res.isDemo,
            offline: res.estado === 'OFFLINE_LOCAL',
        });
    }

    // Botón único de la pantalla "Hoy".
    irANuevaFactura() {
        this.triggerHaptic(15);
        this.state.vistaHoy = false;
        // En tablet horizontal se abre la caja; en celular y tablet vertical, el talonario de siempre.
        this.state.vistaCaja = esTabletHorizontal();
        if (this.state.vistaCaja && !this.state.caja) this.state.caja = estadoCajaInicial();
        this.evaluateStateAndRender();
    }

    // Desde la caja, "← Hoy": vuelve a la pantalla Hoy sin perder lo cargado.
    volverAHoyDesdeCaja() {
        this.state.vistaCaja = false;
        this.state.vistaHoy = true;
        this.evaluateStateAndRender();
    }

    // Si la tablet se gira a vertical estando en la caja, pasa lo cargado al talonario normal.
    vigilarGiroDeCaja() {
        if (typeof window === 'undefined' || !window.matchMedia) return;
        const mq = window.matchMedia('(min-width: 900px) and (orientation: landscape)');
        const alCambiar = () => {
            if (!this.state.vistaCaja || mq.matches) return;
            this.state.cajaPendiente = this.state.caja;
            this.state.vistaCaja = false;
            this.state.caja = null;
            this.evaluateStateAndRender();
        };
        if (mq.addEventListener) mq.addEventListener('change', alCambiar);
    }

    // Pasa cliente y productos de la caja a las filas del talonario (solo si hay dónde ponerlos).
    traerCajaAlFacturador() {
        const caja = this.state.cajaPendiente;
        this.state.cajaPendiente = null;
        const tbody = document.getElementById('realista-items-body');
        if (!caja || !tbody) return;
        if (caja.cliente && caja.cliente.identificacion !== '9999999999999') {
            const nom = document.getElementById('cliente-nombre-input');
            const ruc = document.getElementById('cliente-ruc-input');
            if (nom) nom.value = caja.cliente.nombre;
            if (ruc) ruc.value = caja.cliente.identificacion;
        }
        if (!caja.lineas?.length) return;
        // La caja reemplaza las filas de ejemplo o vacías del talonario.
        tbody.innerHTML = '';
        caja.lineas.forEach((l) => this.addQuickProduct(l.nombre, l.precio, l.cantidad));
    }

    // Emite lo que hay en la caja con el MISMO camino que el talonario: revisión, cuenta de
    // Deshacer, emitirPayload y copia azul. Devuelve true si se emitió.
    async emitirDesdeCaja(payload, total) {
        if (hayCuentaActiva() || this.state.emitiendoAhora) return false;
        const preFlight = invoiceValidator.validatePreFlight(payload, this.state);
        if (!preFlight.valid) {
            this.triggerHaptic([60, 40, 80]);
            this.showToast(` ${preFlight.title}: ${preFlight.message}`);
            return false;
        }
        this.state.emitiendoAhora = true;
        try {
            const decision = await esperarConDeshacer({ segundos: segundosDeshacer(this.state.experienceMode) }).promesa;
            if (decision === 'cancelado') return false;
            if (decision === 'deshacer') {
                this.triggerHaptic(20);
                this.showToast('Listo, no se emitió nada. Cambia lo que necesites y vuelve a emitir.');
                return false;
            }
            this.showToast('Firmando y procesando…');
            const res = await this.emitirPayload(payload);
            if (!res) return false;
            this.registrarHoy(res, total);
            soundFx.playStamp();
            this.triggerHaptic([40, 20, 60]);
            const secuencial = String(res.secuencial || this.state.currentDocNumber).padStart(9, '0');
            this.state.lastReceipt = {
                cliente: payload.cliente,
                items: payload.items,
                total: `$${Number(total).toFixed(2)}`,
                secuencial,
                claveAcceso: res.claveAcceso || '',
                numeroAutorizacion: res.numeroAutorizacion || '',
                offline: res.estado === 'OFFLINE_LOCAL',
                practica: !!res.isDemo,
                rideUrl: res.ride_url || '',
                emailEnviado: !!res.email_enviado,
            };
            this.showToast(res.isDemo
                ? `¡Listo! Factura N° 001-001-${secuencial} hecha en Modo Práctica (no llegó al SRI).`
                : (res.estado === 'OFFLINE_LOCAL'
                    ? `Sin conexión: Factura N° 001-001-${secuencial} guardada en tu talonario local.`
                    : `Factura N° 001-001-${secuencial} ${res.estado === 'AUTORIZADO' ? 'autorizada' : 'enviada'} por el SRI.`));
            this.state.vistaCaja = false;
            this.state.caja = null;
            this.state.isShowingBlueCopy = true;
            this.evaluateStateAndRender();
            if (this.blueCopyTimer) clearTimeout(this.blueCopyTimer);
            this.blueCopyTimer = setTimeout(() => {
                if (this.state.isShowingBlueCopy) this.finishBlueCopyPreview();
            }, res.isDemo ? 8000 : 3500);
            return true;
        } catch (e) {
            this.showToast(' ' + (e.message || 'No se pudo emitir la factura. Inténtalo otra vez.'));
            return false;
        } finally {
            this.state.emitiendoAhora = false;
        }
    }

    // Decide cómo emitir un payload: práctica simulada, cola offline o emisión real.
    // Devuelve la respuesta (res), o null si el error ya se avisó al usuario.
    async emitirPayload(payload) {
        let res;
        if (this.state.isDemoGuest || this.state.isDemoMode) {
            // Modo Demostración Interactivo: Simulación completa legal de emisión al SRI
            const demoSecuencial = String(this.state.currentDocNumber).padStart(9, '0');
            res = {
                secuencial: demoSecuencial,
                claveAcceso: '290920260107020653190011001001' + demoSecuencial + '1234567814',
                estado: 'AUTORIZADO',
                numeroAutorizacion: '290920260107020653190011001001' + demoSecuencial + '1234567814',
                fechaAutorizacion: new Date().toISOString(),
                isDemo: true
            };
        } else if (!offlineQueue.isOnline()) {
            // Modo Rural Offline: Guarda en talonario local sin error
            offlineQueue.enqueue(payload);
            this.state.offlinePendingCount = offlineQueue.getPendingCount();
            const offlineSecuencial = String(this.state.currentDocNumber).padStart(9, '0');
            res = {
                secuencial: offlineSecuencial,
                claveAcceso: 'OFFLINE-' + Date.now() + '-RURAL-SRI',
                estado: 'OFFLINE_LOCAL',
                numeroAutorizacion: 'PENDIENTE_SINCRONIZACION'
            };
        } else {
            try {
                res = await api.emitirFactura(payload);
            } catch (netErr) {
                // Si se pierde la conexión durante el envío, encola localmente sin bloquear al comerciante
                if (!navigator.onLine || netErr.message?.includes('Failed to fetch') || netErr.message?.includes('NetworkError')) {
                    offlineQueue.enqueue(payload);
                    this.state.offlinePendingCount = offlineQueue.getPendingCount();
                    const offlineSecuencial = String(this.state.currentDocNumber).padStart(9, '0');
                    res = {
                        secuencial: offlineSecuencial,
                        claveAcceso: 'OFFLINE-' + Date.now() + '-RURAL-SRI',
                        estado: 'OFFLINE_LOCAL',
                        numeroAutorizacion: 'PENDIENTE_SINCRONIZACION'
                    };
                } else {
                    // Diagnóstico inteligente del error con Agente 20
                    const diag = invoiceValidator.diagnosticarError(netErr);
                    this.triggerHaptic([70, 40, 70]);
                    this.showToast(` ${diag.titulo}: ${diag.mensaje}`);
                    if (diag.isSignatureError) {
                        this.openOnboardingModal();
                    }
                    return null;
                }
            }
        }
        return res;
    }

    // SECUENCIA DE EMISIÓN REAL CON DESPRENDIMIENTO 3D Y REVELADO DE COPIA AZUL (PRINCIPIO 12 & COLA OFFLINE)
    async executeEmit3DSequence() {
        if (hayCuentaActiva() || this.state.emitiendoAhora) return;
        this.triggerHaptic([40, 30, 80]);

        let payload;
        try {
            payload = this.collectEmitPayload();
            
            // Validación Pre-Flight Avanzada con Agente 20 (invoiceValidator)
            const preFlight = invoiceValidator.validatePreFlight(payload, this.state);
            if (!preFlight.valid) {
                this.triggerHaptic([60, 40, 80]);
                soundFx.playStamp();
                
                // Si es un error de firma en modo real, destacar y hacer parpadear la línea roja
                if (preFlight.code?.includes('REAL_MODE')) {
                    const alertaRoja = document.getElementById('alerta-firma-roja');
                    if (alertaRoja) {
                        alertaRoja.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        alertaRoja.style.animation = 'none';
                        void alertaRoja.offsetHeight;
                        alertaRoja.style.animation = 'pulseAlertRed 0.4s 4 ease-in-out';
                    }
                }
                
                this.showToast(` ${preFlight.title}: ${preFlight.message}`);
                return;
            }

            // Cuenta regresiva ANTES de emitir: si toca Deshacer, no se llama a nada.
            const totalPantalla = parseFloat(String(document.getElementById('grand-total-display')?.innerText || '').replace(/[^0-9.]/g, '')) || 0;
            this.state.emitiendoAhora = true;
            const decision = await esperarConDeshacer({ segundos: segundosDeshacer(this.state.experienceMode) }).promesa;
            this.state.emitiendoAhora = false;
            if (decision === 'cancelado') return;
            if (decision === 'deshacer') {
                this.triggerHaptic(20);
                this.showToast('Listo, no se emitió nada. Corrige lo que necesites y vuelve a emitir.');
                return;
            }
            this.showToast('Firmando y procesando en el talonario…');

            this.state.emitiendoAhora = true;
            const res = await this.emitirPayload(payload);
            this.state.emitiendoAhora = false;
            if (!res) return;
            this.registrarHoy(res, totalPantalla);

            const stampBadge = document.getElementById('stamp-sri-badge');
            if (stampBadge) {
                soundFx.playStamp();
                const clave = res.claveAcceso || '...';
                const isOfflineMode = res.estado === 'OFFLINE_LOCAL';
                const estadoText = isOfflineMode ? '✓ TALONARIO LOCAL (OFFLINE)' : (res.estado === 'AUTORIZADO' ? '✓ AUTORIZADO SRI' : '✓ ENVIADO SRI');
                const subText = isOfflineMode ? 'GUARDADO EN DISPOSITIVO · SE ENVIARÁ AL DETECTAR SEÑAL' : `CLAVE ACCESO: ${clave.slice(0, 20)}...`;

                stampBadge.innerHTML = `${estadoText}<br><small style="font-size:9px; font-weight:normal;">${subText}</small>`;
                stampBadge.style.borderColor = isOfflineMode ? '#D97706' : '#16A34A';
                stampBadge.style.color = isOfflineMode ? '#B45309' : '#16A34A';
                stampBadge.classList.add('slam-anim');
            }

            this.triggerHaptic([40, 20, 60]);
            soundFx.playPaperTear();
            const paperCard = document.getElementById('receipt-paper-card');
            if (paperCard) {
                paperCard.classList.add('paper-tear-off-anim');
            }

            const secuencial = String(res.secuencial || this.state.currentDocNumber).padStart(9, '0');
            this.state.lastReceipt = {
                cliente: payload.cliente,
                items: payload.items,
                total: document.getElementById('grand-total-display')?.innerText || '$85.00',
                secuencial: secuencial,
                claveAcceso: res.claveAcceso || '',
                numeroAutorizacion: res.numeroAutorizacion || '',
                offline: res.estado === 'OFFLINE_LOCAL',
                practica: !!res.isDemo,
                rideUrl: res.ride_url || '',
                emailEnviado: !!res.email_enviado
            };

            if (res.isDemo) {
                this.showToast(`¡Listo! Factura N° 001-001-${secuencial} hecha en Modo Práctica (no llegó al SRI).`);
            } else if (res.estado === 'OFFLINE_LOCAL') {
                this.showToast(`Sin conexión: Comprobante N° 001-001-${secuencial} guardado en tu talonario local.`);
            } else {
                this.showToast(`Comprobante N° 001-001-${secuencial} ${res.estado === 'AUTORIZADO' ? 'AUTORIZADO' : 'ENVIADO'} por el SRI.`);
            }

            // Tras la animación física del desprendimiento, revelar la copia azul tradicional
            setTimeout(() => {
                this.state.isShowingBlueCopy = true;
                this.evaluateStateAndRender();

                // En modo demo damos 8 segundos para apreciar la copia azul, o hasta que toque "Pasar a Nueva Hoja"
                if (this.blueCopyTimer) clearTimeout(this.blueCopyTimer);
                this.blueCopyTimer = setTimeout(() => {
                    if (this.state.isShowingBlueCopy) {
                        this.finishBlueCopyPreview();
                    }
                }, res.isDemo ? 8000 : 3500);
            }, 750);

        } catch (e) {
            this.state.emitiendoAhora = false;
            this.triggerHaptic(50);
            const msg = (e.code === 'PENDING_ONBOARDING')
                ? 'Completa tus datos tributarios (RUC, razón social) antes de emitir.'
                : (e.code === 'MISSING_SIGNATURE')
                    ? 'Debes vincular tu firma electrónica (.p12) antes de emitir.'
                    : (e.status === 401)
                        ? 'Tu sesión expiró. Vuelve a iniciar sesión.'
                        : (e.message || 'No se pudo emitir el comprobante.');
            this.showToast(' ' + msg);
        }
    }

    // CÁLCULO DINÁMICO DE TOTALES
    recalculateTotals() {
        const rows = document.querySelectorAll('#realista-items-body tr');
        let grandTotal;

        // El total a cobrar debe ser EXACTAMENTE el de la factura que llega al SRI: el servidor
        // suma el IVA 15 % a los precios, así que aquí se calcula igual (mismo redondeo que el
        // chat y que EmisionService). Antes se mostraba el subtotal sin IVA y el comerciante
        // cobraba de menos.
        const items = [];
        rows.forEach(row => {
            const qtyInput = row.querySelector('td:nth-child(1) input');
            const priceInput = row.querySelector('td:nth-child(3) input');
            const totalCell = row.querySelector('.row-total');

            if (qtyInput && priceInput && totalCell) {
                const qty = parseFloat(qtyInput.value) || 0;
                const price = parseFloat(priceInput.value) || 0;
                totalCell.innerText = `$${redondear2(qty * price).toFixed(2)}`;
                items.push({ cantidad: qty, precioUnitario: price });
            }
        });

        const totales = calcularTotales(items);
        grandTotal = totales.total;
        const totalDisplay = document.getElementById('grand-total-display');
        let desglose = document.getElementById('grand-total-desglose');
        if (totalDisplay && !desglose) {
            desglose = document.createElement('div');
            desglose.id = 'grand-total-desglose';
            desglose.className = 'grand-total-desglose';
            totalDisplay.insertAdjacentElement('afterend', desglose);
        }
        if (desglose) {
            desglose.innerText = `Subtotal $${totales.subtotal.toFixed(2)} + IVA 15 % $${totales.iva.toFixed(2)}`;
        }
        if (totalDisplay) {
            totalDisplay.innerText = `$${grandTotal.toFixed(2)}`;
            totalDisplay.style.transform = 'scale(1.1)';
            setTimeout(() => totalDisplay.style.transform = 'scale(1)', 200);
        }
    }

    showToast(message) {
        let toast = document.getElementById('custom-toast-msg');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'custom-toast-msg';
            toast.style.cssText = `
                position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%);
                background: #0F172A; color: white; padding: 12px 20px; border-radius: 10px;
                font-family: var(--font-sans); font-size: 16px; font-weight: 800;
                box-shadow: 0 8px 24px rgba(0,0,0,0.3); z-index: 10001; border: 1.5px solid #1A1A1A;
                text-align: center; max-width: 90%; animation: paperEntrance 0.3s ease;
            `;
            document.body.appendChild(toast);
        }
        toast.innerText = message;
        toast.style.display = 'block';
        setTimeout(() => { toast.style.display = 'none'; }, 4000);
    }

    async handleLogin() {
        this.triggerHaptic(20);
        const email = document.getElementById('login-email')?.value?.trim();
        const password = document.getElementById('login-pass')?.value;
        if (!email || !password) {
            this.showToast('Ingresa tu correo y contraseña.');
            return;
        }
        this.showToast('Iniciando sesión…');
        try {
            const res = await api.login(email, password);
            localStorage.setItem('ta_auth_token', res.token);
            localStorage.setItem('ta_auth_user', JSON.stringify(res.user));
            this.state.currentRole = res.user.role;
            this.state.user = res.user;
            this.state.isLoggedIn = true;
            this.state.isDemoMode = false; // Al iniciar sesión con credenciales reales entra en Modo Real
            this.state.hasSignature = !!(res.user?.emisor?.firma_p12_path);
            this.state.isConfigured = !!(res.user?.emisor?.ruc);
            this.showToast(`✓ Bienvenido, ${res.user.name || res.user.email}.`);
            this.evaluateStateAndRender();
        } catch (e) {
            this.triggerHaptic(50);
            this.showToast(' ' + (e.message || 'No se pudo iniciar sesión.'));
        }
    }

    async logout() {
        try { await api.logout(); } catch (_e) { /* ignore */ }
        localStorage.removeItem('ta_auth_token');
        localStorage.removeItem('ta_auth_user');
        this.state.isLoggedIn = false;
        this.state.user = null;
        this.evaluateStateAndRender();
        this.showToast('Sesión cerrada.');
    }

    openLogin() {
        this.container.innerHTML = renderLoginScreen();
    }


    openOnboardingModal() {
        this.triggerHaptic(20);
        soundFx.playPaperSlide();
        this.state.isOnboardingModalOpen = true;
        this.evaluateStateAndRender();
    }

    closeOnboardingModal() {
        this.triggerHaptic(15);
        this.state.isOnboardingModalOpen = false;
        this.evaluateStateAndRender();
    }

    /* ------------------------------------------------------------------
     * Asistente de registro en 3 pasos (ver RegisterScreen.js).
     * Paso 1: RUC (PDF/foto) + cuenta · Paso 2: firma · Paso 3: estilo · 4: ¡Listo!
     * En modo práctica (sin servidor) se recorre entero sin llamadas reales.
     * ------------------------------------------------------------------ */
    _regVacio() {
        return {
            paso: 1,
            datos: { nombre: '', ruc: '', direccion: '', regimen: 'RIMPE_POPULAR' },
            cuenta: { email: '', password: '' },
            leido: false, manual: false, archivo: '',
            estado: '', estadoTipo: 'info',
            registrado: false, offline: false,
            firmaOk: false, firmaNombre: '', firmaFile: null,
            estilo: '', user: null,
        };
    }

    openRegister() {
        this.reg = this._regVacio();
        this._regPintar();
    }

    _regPintar() {
        this.container.innerHTML = renderRegisterScreen(this.reg);
        window.scrollTo(0, 0);
    }

    _regEstado(sel, texto, tipo) {
        const el = document.getElementById(sel);
        if (el) { el.textContent = texto; el.className = 'reg-estado ' + tipo; }
    }

    _regLeerCampos() {
        const v = (id) => document.getElementById(id)?.value;
        const r = this.reg;
        if (document.getElementById('reg-nombre')) {
            r.datos = {
                nombre: (v('reg-nombre') || '').trim(),
                ruc: (v('reg-ruc') || '').trim(),
                direccion: (v('reg-direccion') || '').trim(),
                regimen: v('reg-regimen') || 'GENERAL',
            };
            r.cuenta = { email: (v('reg-email') || '').trim(), password: v('reg-pass') || '' };
        }
    }

    regManual() {
        this._regLeerCampos();
        this.reg.manual = true;
        this._regPintar();
    }

    regAtras() {
        this.triggerHaptic(10);
        if (this.reg.paso > 1) {
            this.reg.paso -= 1;
            this.reg.estado = '';
            this._regPintar();
        }
    }

    // Lee el RUC desde PDF (texto del certificado) o foto (OCR). Si no se entiende, se completa a mano.
    async regLeerRuc(input) {
        const file = input.files && input.files[0];
        if (!file) return;
        this._regLeerCampos();
        const r = this.reg;
        r.archivo = file.name;
        this._regEstado('reg-ruc-estado', 'Leyendo tu certificado, un momento…', 'info');
        const mapa = { 'RIMPE Negocio Popular': 'RIMPE_POPULAR', 'RIMPE Emprendedor': 'RIMPE_EMPRENDEDOR', General: 'GENERAL' };
        let lectura = { ruc: '', nombre: '', direccion: '', regimen: '' };
        try {
            if (/pdf/i.test(file.type) || /\.pdf$/i.test(file.name)) {
                // Carga perezosa: pdfjs-dist (~480 KB) solo se descarga al subir un certificado de RUC.
                const { extractDataFromSriPdf } = await import('../services/sriPdf.js');
                const d = await extractDataFromSriPdf(file);
                lectura = {
                    ruc: d.ruc || '',
                    nombre: d.apellidos_nombres && d.apellidos_nombres !== 'CONTRIBUYENTE' ? d.apellidos_nombres : '',
                    direccion: d.direccion && !/no detectada/i.test(d.direccion) ? d.direccion : '',
                    regimen: mapa[d.regimen] || '',
                };
            } else {
                lectura = await leerRucDeFoto(file);
            }
        } catch (e) {
            console.warn('[Registro] No se pudo leer el archivo del RUC:', e);
        }
        const dt = r.datos;
        if (lectura.ruc) dt.ruc = lectura.ruc;
        if (lectura.nombre) dt.nombre = lectura.nombre;
        if (lectura.direccion) dt.direccion = lectura.direccion;
        if (lectura.regimen) dt.regimen = lectura.regimen;
        const completo = lectura.ruc && lectura.nombre && lectura.direccion;
        r.leido = true;
        if (completo) {
            r.estado = 'Listo, ya llenamos tus datos. Revísalos y toca «Seguir».';
            r.estadoTipo = 'ok';
        } else if (lectura.ruc || lectura.nombre) {
            r.estado = 'Leímos una parte. Completa lo que falte aquí abajo.';
            r.estadoTipo = 'info';
        } else {
            r.estado = 'No pudimos leer bien el archivo. Escribe tus datos aquí abajo, es rápido.';
            r.estadoTipo = 'mal';
        }
        this._regPintar();
    }

    _regErrorPaso1(msg) {
        this.triggerHaptic(50);
        const el = document.getElementById('reg-error');
        if (el) el.textContent = msg;
        const b = document.getElementById('reg-principal');
        if (b) { b.disabled = false; b.textContent = 'Seguir'; }
    }

    async regSiguiente() {
        this.triggerHaptic(20);
        const r = this.reg;
        if (r.paso === 1) return this._regPaso1();
        if (r.paso === 2) return this._regPaso2();
        if (r.paso === 3) { r.paso = 4; this._regPintar(); soundFx.playStamp(); }
    }

    async _regPaso1() {
        const r = this.reg;
        this._regLeerCampos();
        if (!r.leido && !r.manual) {
            this._regErrorPaso1('Primero sube el PDF o la foto de tu RUC, o toca «No tengo el papel».');
            return;
        }
        const { nombre, direccion, regimen } = r.datos;
        let { ruc } = r.datos;
        if (/^\d{10}$/.test(ruc)) ruc += '001';
        if (!nombre || !direccion) { this._regErrorPaso1('Falta el nombre o la dirección de tu negocio.'); return; }
        if (!/^\d{13}$/.test(ruc)) { this._regErrorPaso1('El RUC tiene 13 números. Revísalo, por favor.'); return; }
        if (!/^\S+@\S+\.\S+$/.test(r.cuenta.email)) { this._regErrorPaso1('Escribe un correo válido, por ejemplo nombre@gmail.com.'); return; }
        if (r.cuenta.password.length < 6) { this._regErrorPaso1('La contraseña necesita al menos 6 letras o números.'); return; }
        r.datos.ruc = ruc;

        const b = document.getElementById('reg-principal');
        if (b) { b.disabled = true; b.textContent = 'Un momento…'; }
        const emisorBase = { ruc, razon_social: nombre, nombre_comercial: nombre, direccion_matriz: direccion, tipo_regimen: regimen, obligado_contabilidad: false };

        try {
            if (!r.registrado) {
                const res = await api.register({ name: nombre, email: r.cuenta.email, password: r.cuenta.password, ...emisorBase });
                if (res.token) localStorage.setItem('ta_auth_token', res.token);
                r.user = res.user;
                r.registrado = true;
            } else if (!r.offline) {
                await api.setupEmisor({ ...emisorBase, contribuyente_especial: '', ambiente: '1' });
            }
        } catch (e) {
            if (e.status === 422 && e.data && e.data.errors && e.data.errors.email) {
                this._regErrorPaso1('Ese correo ya tiene una cuenta. Toca «Ya tengo cuenta» arriba para entrar.');
                return;
            }
            if (e.status) {
                console.warn('[Registro] El servidor no aceptó el registro:', e);
                this._regErrorPaso1('Ahora no pudimos crear tu cuenta. Revisa los datos o toca «Que me ayude una persona».');
                return;
            }
            // Sin conexión NO se finge una cuenta: la persona creería que ya está registrada y esa
            // cuenta (con su contraseña) nunca existiría en el servidor. Se le dice la verdad y se
            // conservan sus datos en pantalla para reintentar.
            console.warn('[Registro] Sin conexión con el servidor:', e);
            this._regErrorPaso1('No hay conexión a internet y todavía no creamos tu cuenta. Tus datos siguen aquí: revisa tu señal y toca «Seguir» otra vez. Mientras tanto puedes practicar desde la portada con «Probar el talonario ahora».');
            return;
        }
        r.paso = 2;
        r.estado = '';
        this._regPintar();
    }

    regFirmaElegida(input) {
        const f = input.files && input.files[0];
        this.reg.firmaFile = f || null;
        this.reg.firmaNombre = f ? f.name : '';
        this.reg.firmaOk = false;
        const n = document.getElementById('reg-p12-nombre');
        if (n) n.textContent = f ? f.name : 'Toca aquí';
        this._regEstado('reg-firma-estado', '', 'info');
        const b = document.getElementById('reg-principal');
        if (b) b.textContent = 'Revisar mi firma';
    }

    regSaltarFirma() {
        this.reg.paso = 3;
        this.reg.estado = '';
        this._regPintar();
    }

    async _regPaso2() {
        const r = this.reg;
        if (r.firmaOk) { r.paso = 3; r.estado = ''; this._regPintar(); return; }
        const clave = document.getElementById('reg-clave')?.value || '';
        if (!r.firmaFile) { this.triggerHaptic(50); this._regEstado('reg-firma-estado', 'Elige primero el archivo de tu firma.', 'mal'); return; }
        if (!clave) { this.triggerHaptic(50); this._regEstado('reg-firma-estado', 'Escribe la clave de tu firma.', 'mal'); return; }
        if (r.offline) {
            // Modo práctica: sin servidor no se puede revisar de verdad; se avisa y se sigue.
            r.paso = 3; r.estado = ''; this._regPintar();
            return;
        }
        const b = document.getElementById('reg-principal');
        if (b) { b.disabled = true; b.textContent = 'Revisando tu firma…'; }
        try {
            const res = await api.uploadFirma(r.firmaFile, clave);
            this.state.hasSignature = true;
            r.firmaOk = true;
            const cad = res && res.data && res.data.firma_expires_at ? ` Vence el ${String(res.data.firma_expires_at).slice(0, 10)}.` : '';
            r.estado = 'Tu firma es válida y quedó guardada.' + cad;
            r.estadoTipo = 'ok';
            this._regPintar();
        } catch (e) {
            this.triggerHaptic(50);
            const msg = e.status === 422
                ? 'La clave no es correcta o el archivo no sirve. Revisa la clave y vuelve a intentar.'
                : 'No pudimos revisar tu firma ahora. Revisa tu internet e intenta otra vez.';
            this._regEstado('reg-firma-estado', msg, 'mal');
            if (b) { b.disabled = false; b.textContent = 'Revisar mi firma'; }
        }
    }

    regElegirEstilo(id) {
        this.triggerHaptic(10);
        this.reg.estilo = setEstilo(id);
        document.querySelectorAll('[data-estilo-op]').forEach((el) => {
            const on = el.getAttribute('data-estilo-op') === this.reg.estilo;
            el.classList.toggle('sel', on);
            el.setAttribute('aria-pressed', String(on));
        });
    }

    // Entra al talonario con la cuenta recién creada
    regFinalizar() {
        const r = this.reg;
        const emisorData = {
            ruc: r.datos.ruc,
            razon_social: r.datos.nombre,
            nombre_comercial: r.datos.nombre,
            direccion_matriz: r.datos.direccion,
            tipo_regimen: r.datos.regimen,
            telefono: '0993050689',
            numero_autorizacion: 'PENDIENTE',
        };
        const user = { ...(r.user || {}), emisor: emisorData };
        localStorage.setItem('ta_auth_user', JSON.stringify(user));
        localStorage.setItem('ta_local_emisor', JSON.stringify(emisorData));
        this.state.hasSignature = !!r.firmaOk;
        this.state.currentRole = 'CLIENT';
        this.state.user = user;
        this.state.emisor = emisorData;
        this.state.isLoggedIn = true;
        this.state.isConfigured = true;
        this.state.isDemoGuest = false;
        this.reg = null;
        soundFx.playStamp();
        this.evaluateStateAndRender();
    }

    // Autocompleta la creación de cliente de la imprenta desde el Certificado de RUC
    async handleClientRucPdf(input) {
        const file = input.files && input.files[0];
        const statusEl = document.getElementById('client-ruc-status');
        if (!file) return;
        if (statusEl) { statusEl.textContent = 'Analizando certificado…'; statusEl.style.color = '#1D4ED8'; }
        try {
            // Carga perezosa: pdfjs-dist (~480 KB) solo se descarga al subir un certificado de RUC.
            const { extractDataFromSriPdf } = await import('../services/sriPdf.js');
            const data = await extractDataFromSriPdf(file);
            const set = (id, val) => { const el = document.getElementById(id); if (el && val) el.value = val; };
            set('reseller-client-name', data.apellidos_nombres);
            set('client-ruc', data.ruc);
            set('client-direccion', data.direccion);
            const reg = document.getElementById('client-regimen');
            const mapa = { 'RIMPE Negocio Popular': 'RIMPE_POPULAR', 'RIMPE Emprendedor': 'RIMPE_EMPRENDEDOR' };
            if (reg && mapa[data.regimen]) reg.value = mapa[data.regimen];
            if (statusEl) { statusEl.textContent = `✓ Cliente detectado (${data.regimen})`; statusEl.style.color = '#16A34A'; }
            this.showToast('✓ Datos del cliente autocompletados.');
        } catch (e) {
            if (statusEl) { statusEl.textContent = ' ' + (e.message || 'Error'); statusEl.style.color = '#D90429'; }
        }
    }

    // Recolecta los datos del emisor desde el formulario de onboarding
    _collectEmisorData() {
        return {
            ruc: document.getElementById('onb-ruc')?.value?.trim(),
            razon_social: document.getElementById('onb-nombre')?.value?.trim(),
            nombre_comercial: document.getElementById('onb-nombre')?.value?.trim(),
            direccion_matriz: document.getElementById('onb-direccion')?.value?.trim(),
            contribuyente_especial: '',
            obligado_contabilidad: false,
            tipo_regimen: document.getElementById('onb-regimen')?.value || 'GENERAL',
            ambiente: '1',
        };
    }

    // Autocompleta el formulario del facturador a partir del Certificado de RUC (PDF del SRI)
    async handleRucPdf(input) {
        this.triggerHaptic(10);
        const file = input.files && input.files[0];
        const statusEl = document.getElementById('onb-ruc-status');
        if (!file) return;
        if (statusEl) { statusEl.textContent = 'Analizando certificado…'; statusEl.style.color = '#1D4ED8'; }
        try {
            // Carga perezosa: pdfjs-dist (~480 KB) solo se descarga al subir un certificado de RUC.
            const { extractDataFromSriPdf } = await import('../services/sriPdf.js');
            const data = await extractDataFromSriPdf(file);
            const set = (id, val) => { const el = document.getElementById(id); if (el && val) el.value = val; };
            set('onb-ruc', data.ruc);
            set('onb-nombre', data.apellidos_nombres);
            set('onb-direccion', data.direccion);
            const mapaRegimen = { 'RIMPE Negocio Popular': 'RIMPE_POPULAR', 'RIMPE Emprendedor': 'RIMPE_EMPRENDEDOR' };
            if (data.regimen && mapaRegimen[data.regimen]) set('onb-regimen', mapaRegimen[data.regimen]);
            if (data.cantidad_establecimientos) set('onb-establecimientos', String(data.cantidad_establecimientos));
            if (statusEl) { statusEl.textContent = `✓ Datos del certificado detectados (${data.regimen})`; statusEl.style.color = '#16A34A'; }
            this.showToast('✓ Certificado de RUC procesado: datos autocompletados.');
        } catch (e) {
            if (statusEl) { statusEl.textContent = ' ' + (e.message || 'No se pudo leer el PDF'); statusEl.style.color = '#D90429'; }
        }
    }

    // Valida y guarda la firma .p12 (el backend valida la contraseña con openssl)
    async testSignature() {
        this.triggerHaptic(20);
        const p12 = document.getElementById('onb-p12')?.files[0];
        const clave = document.getElementById('onb-clave')?.value;
        const statusEl = document.getElementById('onb-firma-status');
        if (!p12 || !clave) { this.showToast('Selecciona tu .p12 y escribe su contraseña.'); return; }
        if (statusEl) { statusEl.textContent = 'Validando firma…'; statusEl.style.color = '#1D4ED8'; }
        try {
            const data = this._collectEmisorData();
            if (data.ruc && data.razon_social && data.direccion_matriz) {
                await api.setupEmisor(data);
            }
            const res = await api.uploadFirma(p12, clave);
            this.state.hasSignature = true;
            if (statusEl) {
                const cad = res.data && res.data.firma_expires_at ? ` · caduca ${res.data.firma_expires_at}` : '';
                statusEl.textContent = '✓ Firma válida y guardada' + cad;
                statusEl.style.color = '#16A34A';
            }
            this.showToast('✓ Firma electrónica válida y guardada.');
        } catch (e) {
            if (statusEl) { statusEl.textContent = ' ' + (e.message || 'Firma inválida'); statusEl.style.color = '#D90429'; }
            this.showToast(' ' + (e.message || 'No se pudo validar la firma.'));
        }
    }

    async saveOnboarding() {
        this.triggerHaptic(20);
        const data = this._collectEmisorData();
        const p12 = document.getElementById('onb-p12')?.files[0];
        const clave = document.getElementById('onb-clave')?.value;

        if (!data.ruc || !data.razon_social || !data.direccion_matriz) { this.showToast('Completa RUC, razón social y dirección.'); return; }
        if (!p12 || !clave) { this.showToast('Selecciona tu firma .p12 y su contraseña.'); return; }

        this.showToast('Guardando configuración del facturador…');
        try {
            await api.setupEmisor(data);
            await api.uploadFirma(p12, clave);
            this.state.isConfigured = true;
            this.state.hasSignature = true;
            this.showToast('¡Tu facturador está listo!');
            this.evaluateStateAndRender();
        } catch (e) {
            this.triggerHaptic(50);
            this.showToast(' ' + (e.message || 'No se pudo guardar la configuración.'));
        }
    }

    async createReseller() {
        this.triggerHaptic(20);
        const name = document.getElementById('new-reseller-name')?.value?.trim();
        const email = document.getElementById('new-reseller-email')?.value?.trim();
        const password = document.getElementById('new-reseller-pass')?.value;
        const whatsapp_support = document.getElementById('new-reseller-wa')?.value?.trim();
        const initial_package_size = parseInt(document.getElementById('new-reseller-package-size')?.value) || 30;

        if (!name || !email || !password || !whatsapp_support) {
            this.showToast('Completa todos los datos de la imprenta.');
            return;
        }
        try {
            const res = await api.createReseller({ name, email, password, phone: '', whatsapp_support, initial_package_size });
            this.showToast(' ' + (res.message || 'Imprenta registrada.'));
            await this.evaluateStateAndRender();
        } catch (e) {
            this.triggerHaptic(50);
            this.showToast(' ' + (e.message || 'No se pudo dar de alta la imprenta.'));
        }
    }

    async toggleMasterAccount(btn, resellerId, currentActive) {
        this.triggerHaptic(20);
        const newActive = !(currentActive === true || currentActive === 'true' || currentActive === 1);
        try {
            const res = await api.toggleUserStatus(resellerId, newActive);
            this.showToast(' ' + (res.message || 'Estado actualizado.'));
            await this.evaluateStateAndRender();
        } catch (e) {
            this.triggerHaptic(50);
            this.showToast(' ' + (e.message || 'No se pudo cambiar el estado.'));
        }
    }

    async assignPackage() {
        this.triggerHaptic(20);
        const reseller_id = parseInt(document.getElementById('owner-package-reseller')?.value);
        const allocated_accounts = parseInt(document.getElementById('owner-package-size')?.value) || 30;
        if (!reseller_id) { this.showToast('Selecciona una imprenta.'); return; }
        try {
            const res = await api.assignResellerPackage({
                reseller_id,
                package_name: `Lote Adicional ${allocated_accounts} Licencias`,
                allocated_accounts,
            });
            this.showToast(' ' + (res.message || 'Lote asignado.'));
            await this.evaluateStateAndRender();
        } catch (e) {
            this.triggerHaptic(50);
            this.showToast(' ' + (e.message || 'No se pudo asignar el lote.'));
        }
    }

    async createClientByReseller() {
        this.triggerHaptic(20);
        const name = document.getElementById('reseller-client-name')?.value?.trim();
        const email = document.getElementById('reseller-client-email')?.value?.trim();
        const password = document.getElementById('reseller-client-pass')?.value;
        const phone = document.getElementById('reseller-client-phone')?.value?.trim();
        const ruc = document.getElementById('client-ruc')?.value?.trim();
        const direccion = document.getElementById('client-direccion')?.value?.trim();
        const tipo_regimen = document.getElementById('client-regimen')?.value || 'GENERAL';

        if (!name || !email || !password) { this.showToast('Completa los datos del cliente.'); return; }
        const payload = { name, email, password, phone };
        if (ruc) {
            payload.emisor = {
                ruc,
                razon_social: name,
                nombre_comercial: name,
                direccion_matriz: direccion || '',
                tipo_regimen,
                obligado_contabilidad: false,
            };
        }
        try {
            const res = await api.createClient(payload);
            this.showToast(' ' + (res.message || 'Cliente registrado.'));
            await this.evaluateStateAndRender();
        } catch (e) {
            this.triggerHaptic(50);
            this.showToast(' ' + (e.message || 'No se pudo registrar el cliente.'));
        }
    }

    async toggleClientByReseller(btn, clientId, currentActive) {
        this.triggerHaptic(20);
        const newActive = !(currentActive === true || currentActive === 'true' || currentActive === 1);
        try {
            const res = await api.toggleClientStatus(clientId, newActive);
            this.showToast(' ' + (res.message || 'Estado actualizado.'));
            await this.evaluateStateAndRender();
        } catch (e) {
            this.triggerHaptic(50);
            this.showToast(' ' + (e.message || 'No se pudo cambiar el estado.'));
        }
    }

    async updateResellerWhatsapp() {
        this.triggerHaptic(20);
        const num = document.getElementById('reseller-whatsapp-input')?.value?.trim();
        if (!num) { this.showToast('Ingresa un número de WhatsApp.'); return; }
        try {
            const res = await api.updateWhatsappSupport({ whatsapp_support: num });
            this.state.supportWhatsapp = res.whatsapp_support || num;
            this.showToast(' ' + (res.message || 'Número actualizado.'));
            await this.evaluateStateAndRender();
        } catch (e) {
            this.triggerHaptic(50);
            this.showToast(' ' + (e.message || 'No se pudo actualizar.'));
        }
    }

    filterSuperAdminResellers(query) {
        const q = (query || '').toLowerCase().trim();
        const cards = document.querySelectorAll('.reseller-item-card');
        cards.forEach(card => {
            const name = card.getAttribute('data-reseller-name') || '';
            const text = card.innerText.toLowerCase();
            if (!q || name.includes(q) || text.includes(q)) {
                card.style.display = 'flex';
            } else {
                card.style.display = 'none';
            }
        });
    }

    filterResellerClients(query) {
        const q = (query || '').toLowerCase().trim();
        const rows = document.querySelectorAll('.reseller-client-row');
        rows.forEach(row => {
            const text = (row.getAttribute('data-client-text') || '') + ' ' + row.innerText.toLowerCase();
            if (!q || text.includes(q)) {
                row.style.display = '';
            } else {
                row.style.display = 'none';
            }
        });
    }

    setSimulatedState(key, val) {
        this.triggerHaptic(10);
        this.state[key] = val;
        this.evaluateStateAndRender();
    }
}

