import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Archive,
  BookOpen,
  Bot,
  CalendarClock,
  Check,
  CheckCircle2,
  Contact,
  CreditCard,
  Download,
  Eye,
  FileText,
  History,
  LayoutDashboard,
  Loader2,
  LogOut,
  MessageSquare,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  Save,
  Search,
  Settings,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import {
  PERSONALITY_ARCHETYPES,
  STUDIO_PRESETS,
  normalizePersonalityStudio,
  type PersonalityStudioConfig,
  type PersonalityTraitSliders,
} from '../shared/botTypes';
import { apiFetch, getAuthToken } from '../lib/api';
import type { SessionUser } from './AuthView';
import BotCreatorStudio from './BotCreatorStudio';
import BotPlayground, { type SavedPersonalityVersion } from './BotPlayground';
import KnowledgeBaseManager, { type KnowledgeDocCard } from './KnowledgeBaseManager';
import { CustomerWorkspaceSkeleton } from './LoadingSkeletons';
import MobileBottomNav from './MobileBottomNav';
import { PWAInstallButton } from './PWAInstallButton';
import TextSizeControl from './TextSizeControl';
import TrainingChatPanel from './TrainingChatPanel';
import WhatsAppConnectCard, { type WaConnectionState } from './WhatsAppConnectCard';

type CustomerTab =
  | 'overview'
  | 'whatsapp'
  | 'studio'
  | 'creator'
  | 'training'
  | 'knowledge'
  | 'playground'
  | 'contacts'
  | 'automation'
  | 'billing'
  | 'settings';

interface BotConfigPayload {
  botName: string;
  tone: string;
  language: string;
  responseLength: 'concise' | 'balanced' | 'detailed';
  systemPrompt: string;
  welcomeMessage: string;
  commandPrefix: string;
  botMode: 'public' | 'private';
  autoReplyEnabled: boolean;
  aiEnabled: boolean;
  antiDeleteEnabled: boolean;
  viewOnceEnabled: boolean;
  statusViewerEnabled: boolean;
  studio: PersonalityStudioConfig;
  versions: SavedPersonalityVersion[];
}

interface ContactItem {
  id: string;
  primaryJid: string;
  phoneNumber: string | null;
  displayName: string | null;
  notifyName: string | null;
  isGroup: boolean;
  resolutionStatus: string;
  statusWatchMode: 'default' | 'watch' | 'exclude';
  customNotes: string | null;
  lastSeenAt: string | null;
}

interface MemoryPdfItem {
  id: string;
  remoteJid: string;
  contactName: string | null;
  title: string;
  factsCount: number;
  byteSize: number;
  lastConsolidatedAt: string;
}

interface StatusItem {
  id: string;
  senderName: string | null;
  senderPhoneNumber: string | null;
  mediaType: string;
  textContent: string | null;
  caption: string | null;
  viewedByBot: boolean;
  reactedEmoji: string | null;
  postedAt: string;
}

interface VaultItem {
  id: string;
  chatJid: string;
  chatLabel?: string | null;
  senderName: string | null;
  mediaType: string;
  textContent?: string | null;
  caption?: string | null;
  createdAt: string;
}

interface ScheduleItem {
  id: string;
  remoteJid: string;
  content: string;
  sendAt: string;
  recurrence: string;
  status: string;
}

interface PlanItem {
  id: string;
  name: string;
  description: string;
  priceKes: number;
  durationDays: number;
  monthlyMessageLimit: number;
}

const SLIDER_META: Array<{ key: keyof PersonalityTraitSliders; label: string; hint: string }> = [
  { key: 'warmth', label: 'Warmth', hint: 'Friendly vs neutral tone' },
  { key: 'humor', label: 'Humor', hint: 'Playful wit vs straight facts' },
  { key: 'formality', label: 'Formality', hint: 'Casual texting vs polished' },
  { key: 'conciseness', label: 'Conciseness', hint: 'Short lines vs deeper answers' },
  { key: 'proactivity', label: 'Proactivity', hint: 'Suggests helpful next steps' },
  { key: 'salesDrive', label: 'Sales Drive', hint: 'Gentle order & booking nudges' },
  { key: 'sarcasm', label: 'Dry Wit', hint: 'Subtle sarcasm level' },
  { key: 'swahiliBlend', label: 'Swahili / Sheng', hint: 'Natural local language blend' },
];

const NAV_ITEMS: Array<{ key: CustomerTab; label: string; icon: React.ReactNode }> = [
  { key: 'overview', label: 'Overview', icon: <LayoutDashboard className="h-4 w-4" /> },
  { key: 'whatsapp', label: 'WhatsApp', icon: <MessageSquare className="h-4 w-4" /> },
  { key: 'studio', label: 'Personality', icon: <SlidersHorizontal className="h-4 w-4" /> },
  { key: 'creator', label: 'Bot Creator', icon: <Wand2 className="h-4 w-4" /> },
  { key: 'training', label: 'Training', icon: <MessageSquarePlus className="h-4 w-4" /> },
  { key: 'knowledge', label: 'Memory Docs', icon: <BookOpen className="h-4 w-4" /> },
  { key: 'playground', label: 'Playground', icon: <Sparkles className="h-4 w-4" /> },
  { key: 'contacts', label: 'Contacts & PDFs', icon: <Contact className="h-4 w-4" /> },
  { key: 'automation', label: 'Status & Vault', icon: <Archive className="h-4 w-4" /> },
  { key: 'billing', label: 'Billing', icon: <CreditCard className="h-4 w-4" /> },
  { key: 'settings', label: 'Settings', icon: <Settings className="h-4 w-4" /> },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function splitCsvLines(val: string): string[] {
  return val
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export default function CustomerDashboard({
  user,
  onLogout,
  onOpenAdmin,
  initialTabOverride,
  mustSetPassword = false,
  onPasswordUpdated,
}: {
  user: SessionUser;
  onLogout: () => Promise<void>;
  onOpenAdmin?: () => void;
  initialTabOverride?: string;
  mustSetPassword?: boolean;
  onPasswordUpdated?: () => void;
}) {
  const validInitialTab = (NAV_ITEMS.some((i) => i.key === initialTabOverride)
    ? initialTabOverride
    : 'overview') as CustomerTab;

  const [tab, setTab] = useState<CustomerTab>(validInitialTab);
  const [loading, setLoading] = useState(true);
  const [dbWarning, setDbWarning] = useState<string | null>(null);

  const [wa, setWa] = useState<WaConnectionState | null>(null);
  const [config, setConfig] = useState<BotConfigPayload | null>(null);
  const [docs, setDocs] = useState<KnowledgeDocCard[]>([]);
  const [plans, setPlans] = useState<PlanItem[]>([]);

  // Personality Studio editing state
  const [draftConfig, setDraftConfig] = useState<BotConfigPayload | null>(null);
  const [savingStudio, setSavingStudio] = useState(false);
  const [snapshotLabel, setSnapshotLabel] = useState('');
  const [studioNotice, setStudioNotice] = useState('');
  const [studioError, setStudioError] = useState('');
  const [ignoredInput, setIgnoredInput] = useState('');

  // Contacts & Memory PDFs state
  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [contactSearch, setContactSearch] = useState('');
  const [contactFilter, setContactFilter] = useState<'all' | 'resolved' | 'groups'>('all');
  const [syncingContacts, setSyncingContacts] = useState(false);
  const [importText, setImportText] = useState('');
  const [importingContacts, setImportingContacts] = useState(false);
  const [contactsNotice, setContactsNotice] = useState('');
  const [memoryPdfs, setMemoryPdfs] = useState<MemoryPdfItem[]>([]);
  const [consolidatingPdfs, setConsolidatingPdfs] = useState(false);

  // Automation / Vault / Schedules state
  const [vaultSub, setVaultSub] = useState<'statuses' | 'viewonce' | 'antidelete' | 'schedules'>('statuses');
  const [statusPrefs, setStatusPrefs] = useState({
    autoViewStatus: true,
    autoReactStatus: false,
    statusReactionEmojis: ['❤️', '🔥', '😍', '👏'],
    monitorMode: 'all',
  });
  const [statuses, setStatuses] = useState<StatusItem[]>([]);
  const [viewOnce, setViewOnce] = useState<VaultItem[]>([]);
  const [antiDelete, setAntiDelete] = useState<VaultItem[]>([]);
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [newSchedTo, setNewSchedTo] = useState('');
  const [newSchedText, setNewSchedText] = useState('');
  const [newSchedAt, setNewSchedAt] = useState('');
  const [autoNotice, setAutoNotice] = useState('');

  // Settings / password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPw, setSavingPw] = useState(false);
  const [pwNotice, setPwNotice] = useState('');
  const [pwError, setPwError] = useState('');

  // Billing & Lipwa M-Pesa STK Push state
  const [lipwaEnabled, setLipwaEnabled] = useState(false);
  const [activeSub, setActiveSub] = useState<{
    planId: string;
    planName: string;
    priceKes: number;
    durationDays: number;
    monthlyMessageLimit: number;
    status: string;
    daysRemaining?: number;
    currentPeriodEnd: string | null;
  } | null>(null);
  const [subState, setSubState] = useState<{
    effectiveStatus: 'active' | 'deactivated' | 'expired' | 'none';
    status: string;
    planId: string;
    planName: string;
    priceKes: number;
    daysRemaining: number;
    currentPeriodEnd: string | null;
  } | null>(null);
  const [checkoutPlan, setCheckoutPlan] = useState<PlanItem | null>(null);
  const [mpesaPhone, setMpesaPhone] = useState('');
  const [stkBusy, setStkBusy] = useState(false);
  const [stkError, setStkError] = useState('');
  const [stkState, setStkState] = useState<{
    paymentId: string;
    pushId: string;
    amountKes: number;
    phone: string;
    startedAt: number;
    verifyWindowMs: number;
    status: 'PENDING' | 'PAID' | 'FAILED' | 'EXPIRED';
    receiptNumber?: string | null;
    planName: string;
  } | null>(null);
  const [stkClockMs, setStkClockMs] = useState(0);

  useEffect(() => {
    if (initialTabOverride && NAV_ITEMS.some((i) => i.key === initialTabOverride)) {
      setTab(initialTabOverride as CustomerTab);
    }
  }, [initialTabOverride]);

  const loadCoreData = useCallback(async () => {
    try {
      const [waRes, cfgRes, kbRes, plansRes] = await Promise.allSettled([
        apiFetch<WaConnectionState>('/api/whatsapp'),
        apiFetch<BotConfigPayload>('/api/bot/config'),
        apiFetch<{ docs: KnowledgeDocCard[] }>('/api/bot/knowledge'),
        apiFetch<{ plans: PlanItem[] }>('/api/plans'),
      ]);

      let warned: string | null = null;
      if (waRes.status === 'fulfilled') setWa(waRes.value);
      else warned = waRes.reason instanceof Error ? waRes.reason.message : 'Database temporarily unavailable.';

      if (cfgRes.status === 'fulfilled') {
        const normalized: BotConfigPayload = {
          ...cfgRes.value,
          studio: normalizePersonalityStudio(cfgRes.value.studio),
          versions: cfgRes.value.versions || [],
        };
        setConfig(normalized);
        setDraftConfig((prev) => prev ?? normalized);
        setIgnoredInput((normalized.studio.automation.ignoredNumbers || []).join(', '));
      } else if (!warned) {
        warned = cfgRes.reason instanceof Error ? cfgRes.reason.message : null;
      }

      if (kbRes.status === 'fulfilled') setDocs(kbRes.value.docs || []);
      if (plansRes.status === 'fulfilled') setPlans(plansRes.value.plans || []);

      apiFetch<{
        lipwaEnabled?: boolean;
        subscription?: typeof activeSub;
        subscriptionState?: typeof subState;
      }>('/api/billing/subscription')
        .then((b) => {
          setLipwaEnabled(Boolean(b.lipwaEnabled));
          setActiveSub(b.subscription ?? null);
          setSubState(b.subscriptionState ?? null);
        })
        .catch(() => {});

      setDbWarning(warned);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadContactsAndPdfs = useCallback(async () => {
    const [cRes, pdfRes] = await Promise.allSettled([
      apiFetch<{ contacts: ContactItem[] }>('/api/whatsapp/contacts?includeGroups=true&limit=200'),
      apiFetch<{ pdfs: MemoryPdfItem[] }>('/api/whatsapp/memory'),
    ]);
    if (cRes.status === 'fulfilled') setContacts(cRes.value.contacts || []);
    if (pdfRes.status === 'fulfilled') setMemoryPdfs(pdfRes.value.pdfs || []);
  }, []);

  const loadAutomationData = useCallback(async () => {
    const [stRes, voRes, adRes, scRes] = await Promise.allSettled([
      apiFetch<{ preferences?: typeof statusPrefs; items?: StatusItem[] }>('/api/whatsapp/statuses'),
      apiFetch<{ items?: VaultItem[] }>('/api/whatsapp/view-once'),
      apiFetch<{ items?: VaultItem[] }>('/api/whatsapp/anti-delete'),
      apiFetch<{ schedules?: ScheduleItem[] }>('/api/whatsapp/schedules'),
    ]);
    if (stRes.status === 'fulfilled') {
      if (stRes.value.preferences) setStatusPrefs((prev) => ({ ...prev, ...stRes.value.preferences }));
      if (stRes.value.items) setStatuses(stRes.value.items);
    }
    if (voRes.status === 'fulfilled') setViewOnce(voRes.value.items || []);
    if (adRes.status === 'fulfilled') setAntiDelete(adRes.value.items || []);
    if (scRes.status === 'fulfilled') setSchedules(scRes.value.schedules || []);
  }, []);

  useEffect(() => {
    void loadCoreData();
  }, [loadCoreData]);

  const loadBilling = useCallback(async () => {
    try {
      const [b, p] = await Promise.allSettled([
        apiFetch<{
          lipwaEnabled?: boolean;
          subscription?: typeof activeSub;
          subscriptionState?: typeof subState;
        }>('/api/billing/subscription'),
        apiFetch<{ plans: PlanItem[] }>('/api/plans'),
      ]);
      if (b.status === 'fulfilled') {
        setLipwaEnabled(Boolean(b.value.lipwaEnabled));
        setActiveSub(b.value.subscription ?? null);
        setSubState(b.value.subscriptionState ?? null);
      }
      if (p.status === 'fulfilled' && Array.isArray(p.value.plans)) {
        setPlans(p.value.plans);
      }
    } catch {
      // ignore transient billing refresh failures
    }
  }, []);

  useEffect(() => {
    if (tab === 'contacts' || tab === 'overview') void loadContactsAndPdfs();
    if (tab === 'automation') void loadAutomationData();
    if (tab === 'billing') void loadBilling();
  }, [tab, loadContactsAndPdfs, loadAutomationData, loadBilling]);

  useEffect(() => {
    if (!stkState || stkState.status !== 'PENDING') return;
    setStkClockMs(Date.now());
    const tick = window.setInterval(() => setStkClockMs(Date.now()), 250);
    const poll = window.setInterval(() => {
      apiFetch<{
        ok: boolean;
        status?: 'PENDING' | 'PAID' | 'FAILED' | 'EXPIRED';
        receiptNumber?: string | null;
      }>(`/api/billing/lipwa/status/${encodeURIComponent(stkState.paymentId)}`)
        .then((res) => {
          if (!res.ok || !res.status || res.status === 'PENDING') return;
          setStkState((prev) =>
            prev && prev.paymentId === stkState.paymentId
              ? { ...prev, status: res.status!, receiptNumber: res.receiptNumber ?? prev.receiptNumber }
              : prev
          );
          if (res.status === 'PAID') {
            void loadBilling();
          }
        })
        .catch(() => {});
    }, 3000);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(poll);
    };
  }, [stkState, loadBilling]);

  async function handleStartLipwaStk(e: React.FormEvent) {
    e.preventDefault();
    if (!checkoutPlan) return;
    setStkBusy(true);
    setStkError('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        paymentId?: string;
        pushId?: string;
        amountKes?: number;
        phone?: string;
        startedAt?: number;
        verifyWindowMs?: number;
        error?: string;
      }>('/api/billing/lipwa/stkpush', {
        method: 'POST',
        body: JSON.stringify({ planId: checkoutPlan.id, phone: mpesaPhone.trim() }),
      });
      if (!res.ok || !res.paymentId) {
        setStkError(res.error || 'Unable to send M-Pesa prompt.');
        return;
      }
      setStkClockMs(Date.now());
      setStkState({
        paymentId: res.paymentId,
        pushId: res.pushId || '',
        amountKes: res.amountKes || checkoutPlan.priceKes,
        phone: res.phone || mpesaPhone.trim(),
        startedAt: res.startedAt || Date.now(),
        verifyWindowMs: res.verifyWindowMs || 80_000,
        status: 'PENDING',
        planName: checkoutPlan.name,
      });
    } catch (err) {
      setStkError(err instanceof Error ? err.message : 'Unable to send M-Pesa prompt.');
    } finally {
      setStkBusy(false);
    }
  }

  const filteredContacts = useMemo(() => {
    const q = contactSearch.trim().toLowerCase();
    return contacts.filter((c) => {
      if (contactFilter === 'groups' && !c.isGroup) return false;
      if (contactFilter === 'resolved' && c.resolutionStatus !== 'resolved') return false;
      if (!q) return true;
      return (
        (c.displayName || '').toLowerCase().includes(q) ||
        (c.notifyName || '').toLowerCase().includes(q) ||
        (c.phoneNumber || '').toLowerCase().includes(q) ||
        c.primaryJid.toLowerCase().includes(q)
      );
    });
  }, [contacts, contactSearch, contactFilter]);

  async function saveStudioConfig(override?: Partial<BotConfigPayload>, customLabel?: string) {
    const target = override && draftConfig ? { ...draftConfig, ...override } : draftConfig;
    if (!target) return;
    setSavingStudio(true);
    setStudioError('');
    setStudioNotice('');
    try {
      const studioToSave: PersonalityStudioConfig = {
        ...target.studio,
        automation: {
          ...target.studio.automation,
          ignoredNumbers: splitCsvLines(ignoredInput),
        },
      };
      const res = await apiFetch<{ ok: boolean; config: BotConfigPayload }>('/api/bot/config', {
        method: 'PUT',
        body: JSON.stringify({
          ...target,
          studio: studioToSave,
          saveSnapshotLabel: (customLabel ?? snapshotLabel).trim() || undefined,
        }),
      });
      const updated = {
        ...res.config,
        studio: normalizePersonalityStudio(res.config.studio),
        versions: res.config.versions || [],
      };
      setConfig(updated);
      setDraftConfig(updated);
      setSnapshotLabel('');
      setStudioNotice('Personality Studio saved & synced live with your WhatsApp bot.');
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Unable to save personality settings.');
    } finally {
      setSavingStudio(false);
    }
  }

  function applyPreset(presetId: string) {
    const preset = STUDIO_PRESETS.find((p) => p.id === presetId);
    if (!preset || !draftConfig) return;
    setDraftConfig({
      ...draftConfig,
      tone: preset.tone,
      responseLength: preset.responseLength,
      studio: {
        ...draftConfig.studio,
        activePresetId: preset.id,
        archetypeWeights: { ...preset.archetypeWeights },
        traitSliders: { ...preset.traitSliders },
        cards: { ...draftConfig.studio.cards, ...preset.cardsPatch },
      },
    });
    setStudioNotice(`Loaded "${preset.name}" — tap Save Changes to activate on WhatsApp.`);
  }

  async function handleSyncContacts() {
    setSyncingContacts(true);
    setContactsNotice('');
    try {
      const res = await apiFetch<{ ok: boolean; synced?: number; message?: string }>('/api/whatsapp/contacts/sync', {
        method: 'POST',
      });
      setContactsNotice(res.message || `Synced ${res.synced ?? 0} contact(s) from WhatsApp.`);
      await loadContactsAndPdfs();
    } catch (err) {
      setContactsNotice(err instanceof Error ? err.message : 'Unable to sync contacts right now.');
    } finally {
      setSyncingContacts(false);
    }
  }

  async function handlePhonebookImport() {
    const nav = navigator as unknown as {
      contacts?: {
        select?: (props: string[], opts?: { multiple?: boolean }) => Promise<Array<{ name?: string[]; tel?: string[] }>>;
      };
    };
    if (nav.contacts?.select) {
      try {
        const picked = await nav.contacts.select(['name', 'tel'], { multiple: true });
        const entries = picked
          .map((p) => ({ name: p.name?.[0] || '', phone: p.tel?.[0] || '' }))
          .filter((e) => e.phone);
        if (entries.length === 0) return;
        setImportingContacts(true);
        const res = await apiFetch<{ imported?: number }>('/api/whatsapp/contacts/import', {
          method: 'POST',
          body: JSON.stringify({ contacts: entries }),
        });
        setContactsNotice(`Imported ${res.imported ?? entries.length} phone contact(s).`);
        await loadContactsAndPdfs();
        return;
      } catch {
        // user cancelled or API blocked in WebView
      } finally {
        setImportingContacts(false);
      }
    }
    setContactsNotice('Direct phone picker is not available in this browser. Paste numbers below (e.g. Jane, +254712345678).');
  }

  async function handlePasteImport(e: React.FormEvent) {
    e.preventDefault();
    const lines = importText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;
    const entries = lines
      .map((line) => {
        const parts = line.split(/[,;\t]+/).map((p) => p.trim());
        if (parts.length >= 2) return { name: parts[0], phone: parts[1] };
        return { name: '', phone: parts[0] };
      })
      .filter((e) => e.phone.replace(/\D/g, '').length >= 7);

    if (entries.length === 0) {
      setContactsNotice('Enter at least one valid phone number per line.');
      return;
    }
    setImportingContacts(true);
    try {
      const res = await apiFetch<{ imported?: number }>('/api/whatsapp/contacts/import', {
        method: 'POST',
        body: JSON.stringify({ contacts: entries }),
      });
      setImportText('');
      setContactsNotice(`Imported ${res.imported ?? entries.length} contact(s) cleanly.`);
      await loadContactsAndPdfs();
    } catch (err) {
      setContactsNotice(err instanceof Error ? err.message : 'Contact import failed.');
    } finally {
      setImportingContacts(false);
    }
  }

  async function handleUpdateContactWatch(idOrJid: string, statusWatchMode: 'default' | 'watch' | 'exclude') {
    await apiFetch('/api/whatsapp/contacts/update', {
      method: 'POST',
      body: JSON.stringify({ idOrJid, statusWatchMode }),
    }).catch(() => {});
    setContacts((prev) => prev.map((c) => (c.id === idOrJid || c.primaryJid === idOrJid ? { ...c, statusWatchMode } : c)));
  }

  async function handleConsolidatePdfs() {
    setConsolidatingPdfs(true);
    setContactsNotice('');
    try {
      const res = await apiFetch<{ processed?: number; created?: number; message?: string }>(
        '/api/whatsapp/memory/consolidate',
        { method: 'POST' }
      );
      setContactsNotice(res.message || `Memory PDF compile complete (${res.processed ?? 0} checked).`);
      await loadContactsAndPdfs();
    } catch (err) {
      setContactsNotice(err instanceof Error ? err.message : 'Memory PDF compile unavailable.');
    } finally {
      setConsolidatingPdfs(false);
    }
  }

  async function handleDownloadPdf(pdf: MemoryPdfItem) {
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/whatsapp/memory/${encodeURIComponent(pdf.id)}/pdf`, {
        credentials: 'include',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) throw new Error('Unable to download PDF');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(pdf.title || 'memory').replace(/[^a-z0-9_-]+/gi, '_')}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setContactsNotice(err instanceof Error ? err.message : 'PDF download failed.');
    }
  }

  async function handleSaveStatusPrefs() {
    setAutoNotice('');
    try {
      await apiFetch('/api/whatsapp/statuses/preferences', {
        method: 'POST',
        body: JSON.stringify(statusPrefs),
      });
      setAutoNotice('Status preferences updated.');
    } catch (err) {
      setAutoNotice(err instanceof Error ? err.message : 'Unable to save status preferences.');
    }
  }

  async function handleCreateSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!newSchedTo.trim() || !newSchedText.trim() || !newSchedAt) return;
    setAutoNotice('');
    try {
      await apiFetch('/api/whatsapp/schedules', {
        method: 'POST',
        body: JSON.stringify({
          remoteJid: newSchedTo.trim(),
          content: newSchedText.trim(),
          sendAt: new Date(newSchedAt).toISOString(),
        }),
      });
      setNewSchedTo('');
      setNewSchedText('');
      setNewSchedAt('');
      setAutoNotice('Scheduled message queued.');
      await loadAutomationData();
    } catch (err) {
      setAutoNotice(err instanceof Error ? err.message : 'Failed to schedule message.');
    }
  }

  async function handleCancelSchedule(id: string) {
    await apiFetch(`/api/whatsapp/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
    setSchedules((prev) => prev.filter((s) => s.id !== id));
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    if (newPassword.length < 6) {
      setPwError('New password must be at least 6 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError('Passwords do not match.');
      return;
    }
    setSavingPw(true);
    setPwError('');
    setPwNotice('');
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: currentPassword || undefined, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPwNotice('Password updated successfully.');
      onPasswordUpdated?.();
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setSavingPw(false);
    }
  }

  if (loading) return <CustomerWorkspaceSkeleton />;

  const readyDocsCount = docs.filter((d) => d.status === 'ready' || !d.status).length;
  const activeConfig = draftConfig ?? config;
  const isConnected = wa?.status === 'connected';
  const currentTabMeta = NAV_ITEMS.find((i) => i.key === tab) ?? NAV_ITEMS[0];

  const mobileNavItems = [
    { key: 'overview', label: 'Home', icon: <LayoutDashboard className="h-5 w-5" /> },
    { key: 'whatsapp', label: 'Link', icon: <MessageSquare className="h-5 w-5" /> },
    { key: 'studio', label: 'Studio', icon: <SlidersHorizontal className="h-5 w-5" /> },
    { key: 'contacts', label: 'Contacts', icon: <Contact className="h-5 w-5" /> },
    { key: 'settings', label: 'More', icon: <Settings className="h-5 w-5" /> },
  ];

  return (
    <div className="flex min-h-screen flex-col bg-[#080B10] pb-20 text-[#F1F5F9] lg:flex-row lg:pb-0">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col justify-between border-r border-slate-400/15 bg-[#0C1118] p-4 lg:sticky lg:top-0 lg:flex lg:h-screen">
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto">
          <div className="flex items-center gap-2.5 px-2 pt-1">
            <img src="/icon.svg" alt="Ultimate Bot" className="h-8 w-8 rounded-xl" />
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-semibold text-white">Ultimate Bot</p>
              <p className="truncate text-[11px] text-[#34D399]">Text-Only Free AI</p>
            </div>
          </div>

          <nav className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const active = item.key === tab;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setTab(item.key)}
                  className={`flex min-h-[40px] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium transition-colors ${
                    active
                      ? 'bg-[#10B981]/15 text-[#34D399] font-semibold'
                      : 'text-[#94A3B8] hover:bg-white/[0.04] hover:text-white'
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-2 border-t border-slate-400/15 pt-3">
          <div className="px-2">
            <p className="truncate text-xs font-semibold text-white">{user.fullName || user.phone || 'Customer'}</p>
            <p className="truncate font-mono text-[11px] text-zinc-400">{user.phone || user.email || ''}</p>
          </div>
          {onOpenAdmin && (
            <button
              type="button"
              onClick={onOpenAdmin}
              className="flex min-h-[38px] w-full items-center gap-2 rounded-xl border border-[#38BDF8]/35 bg-[#38BDF8]/10 px-3 text-xs font-semibold text-[#38BDF8] hover:bg-[#38BDF8]/20"
            >
              <Shield className="h-3.5 w-3.5" /> Admin Console
            </button>
          )}
          <button
            type="button"
            onClick={() => void onLogout()}
            className="flex min-h-[38px] w-full items-center gap-2 rounded-xl border border-white/10 px-3 text-xs font-medium text-zinc-300 hover:border-red-900/60 hover:text-red-300"
          >
            <LogOut className="h-3.5 w-3.5" /> Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="min-w-0 flex-1">
        <header className="sticky-chrome pt-safe sticky top-0 z-30 border-x-0 border-t-0">
          <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-3.5 sm:h-16 sm:px-6">
            <div className="flex min-w-0 items-center gap-2.5">
              <img src="/icon.svg" alt="" className="h-7 w-7 rounded-lg lg:hidden" />
              <div className="min-w-0">
                <p className="truncate font-display text-sm font-semibold text-white sm:text-base">
                  {currentTabMeta.label}
                </p>
                <p className="hidden truncate text-[11px] text-zinc-400 sm:block">
                  Studio / {activeConfig?.botName || 'My Assistant'}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <span
                className={`hidden items-center gap-1.5 font-mono text-[11px] font-semibold sm:inline-flex ${
                  isConnected ? 'text-[#34D399]' : 'text-amber-300'
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${isConnected ? 'bg-[#10B981]' : 'bg-amber-400'}`} />
                {isConnected ? 'WhatsApp Live' : 'Not Linked'}
              </span>
              <TextSizeControl compact />
              <PWAInstallButton compact />
              {onOpenAdmin && (
                <button
                  type="button"
                  onClick={onOpenAdmin}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#38BDF8]/35 bg-[#38BDF8]/10 px-2.5 text-[11px] font-semibold text-[#38BDF8] lg:hidden"
                >
                  <Shield className="h-3.5 w-3.5" /> Admin
                </button>
              )}
            </div>
          </div>

          {/* Mobile quick section scroller */}
          <div className="no-scrollbar flex gap-1.5 overflow-x-auto border-t border-white/5 px-3 py-1.5 lg:hidden">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                className={`min-h-[34px] shrink-0 whitespace-nowrap rounded-lg px-2.5 text-[11px] font-medium ${
                  tab === item.key
                    ? 'bg-[#10B981] font-semibold text-[#04120B]'
                    : 'bg-white/[0.04] text-zinc-300'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </header>

        <main className="mx-auto max-w-6xl space-y-5 p-3.5 sm:p-6">
          {mustSetPassword && tab !== 'settings' && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-950/30 px-4 py-3 text-xs text-amber-200">
              <span>Account recovered via WhatsApp. Set a new password in Settings to secure your account.</span>
              <button
                type="button"
                onClick={() => setTab('settings')}
                className="min-h-[34px] rounded-lg bg-amber-400 px-3 py-1 font-semibold text-[#080B10]"
              >
                Open Settings
              </button>
            </div>
          )}

          {dbWarning && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-950/25 px-4 py-3 text-xs text-amber-200">
              {dbWarning}
            </div>
          )}

          {/* OVERVIEW */}
          {tab === 'overview' && (
            <div className="space-y-5">
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="surface-card rounded-2xl p-4">
                  <span className="text-[11px] text-zinc-400">WhatsApp Status</span>
                  <p className={`mt-1.5 font-mono text-sm font-semibold ${isConnected ? 'text-[#34D399]' : 'text-amber-300'}`}>
                    {isConnected ? 'Connected 24/7' : wa?.status ? wa.status.replace(/_/g, ' ') : 'Not Linked'}
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-zinc-500">
                    {wa?.phoneNumber ? `+${wa.phoneNumber}` : 'Ready to pair'}
                  </p>
                </div>
                <div className="surface-card rounded-2xl p-4">
                  <span className="text-[11px] text-zinc-400">Memory Docs</span>
                  <p className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-white">{readyDocsCount}</p>
                  <p className="mt-0.5 text-[11px] text-zinc-500">FAQs &amp; cards active</p>
                </div>
                <div className="surface-card rounded-2xl p-4">
                  <span className="text-[11px] text-zinc-400">Synced Contacts</span>
                  <p className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-[#38BDF8]">{contacts.length}</p>
                  <p className="mt-0.5 text-[11px] text-zinc-500">Auto-synced from WhatsApp</p>
                </div>
                <div className="surface-card rounded-2xl p-4">
                  <span className="text-[11px] text-zinc-400">AI Memory PDFs</span>
                  <p className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-[#34D399]">{memoryPdfs.length}</p>
                  <p className="mt-0.5 text-[11px] text-zinc-500">Built while worker is idle</p>
                </div>
              </div>

              <section className="surface-card-accent rounded-2xl p-5">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <h2 className="font-display text-base font-semibold text-white sm:text-lg">
                      {activeConfig?.botName || 'Your WhatsApp AI'} runs continuously on Railway
                    </h2>
                    <p className="mt-1 max-w-2xl text-xs leading-relaxed text-zinc-300">
                      Even when your phone goes offline or switches off, your bot keeps replying on WhatsApp, shows a live
                      typing indicator while thinking, auto-syncs contacts, and routes replies through verified $0 text models.
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setTab('whatsapp')}
                      className="neon-glow-btn min-h-[42px] rounded-xl bg-[#10B981] px-4 text-xs font-semibold text-[#04120B] hover:bg-[#34D399]"
                    >
                      {isConnected ? 'Manage Link' : 'Link WhatsApp'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setTab('studio')}
                      className="min-h-[42px] rounded-xl border border-white/15 bg-[#0D121A] px-4 text-xs font-semibold text-white hover:border-[#10B981]"
                    >
                      Personality Studio
                    </button>
                  </div>
                </div>
              </section>

              <div className="grid gap-3 sm:grid-cols-3">
                {[
                  {
                    t: 'Personality Studio',
                    d: 'Mix archetypes, tune 8 sliders, edit your 20 cards, and set quiet hours.',
                    key: 'studio' as CustomerTab,
                    icon: <SlidersHorizontal className="h-4 w-4 text-[#34D399]" />,
                  },
                  {
                    t: 'Bot Creator & Training',
                    d: 'Describe your vibe in plain chat or paste notes — no prompt writing stress.',
                    key: 'creator' as CustomerTab,
                    icon: <Wand2 className="h-4 w-4 text-[#38BDF8]" />,
                  },
                  {
                    t: 'Live Playground',
                    d: 'Test multi-turn replies and compare two personalities side-by-side.',
                    key: 'playground' as CustomerTab,
                    icon: <Sparkles className="h-4 w-4 text-[#34D399]" />,
                  },
                ].map((card) => (
                  <button
                    key={card.key}
                    type="button"
                    onClick={() => setTab(card.key)}
                    className="surface-card flex flex-col items-start rounded-2xl p-4 text-left transition-colors hover:border-[#10B981]/50"
                  >
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-[#0D121A]">
                      {card.icon}
                    </div>
                    <p className="mt-3 font-display text-sm font-semibold text-white">{card.t}</p>
                    <p className="mt-1 text-xs leading-relaxed text-zinc-400">{card.d}</p>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* WHATSAPP LINK */}
          {tab === 'whatsapp' && (
            <WhatsAppConnectCard
              initialData={wa}
              onConnectedChange={() => {
                void loadCoreData();
                void loadContactsAndPdfs();
              }}
            />
          )}

          {/* PERSONALITY STUDIO */}
          {tab === 'studio' && activeConfig && (
            <div className="space-y-5">
              <section className="surface-card rounded-2xl p-4 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
                  <div>
                    <h2 className="flex items-center gap-2 font-display text-lg font-semibold text-white">
                      <SlidersHorizontal className="h-4 w-4 text-[#34D399]" /> Personality Studio
                    </h2>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      Shape how your assistant speaks, jokes, sells, handles groups, and saves AI credits.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={savingStudio}
                    onClick={() => void saveStudioConfig()}
                    className="neon-glow-btn inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#10B981] px-4 text-xs font-semibold text-[#04120B] disabled:opacity-50"
                  >
                    {savingStudio ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                    {savingStudio ? 'Saving...' : 'Save Changes'}
                  </button>
                </div>

                {studioNotice && (
                  <p className="mt-3 rounded-xl border border-[#10B981]/35 bg-[#10B981]/10 px-3.5 py-2 text-xs text-[#34D399]">
                    {studioNotice}
                  </p>
                )}
                {studioError && (
                  <p className="mt-3 rounded-xl border border-red-900/60 bg-red-950/35 px-3.5 py-2 text-xs text-red-300">
                    {studioError}
                  </p>
                )}

                {/* Preset cards */}
                <div className="mt-4">
                  <p className="mb-2 text-xs font-semibold text-zinc-300">Quick Personality Presets</p>
                  <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    {STUDIO_PRESETS.map((preset) => {
                      const active = activeConfig.studio.activePresetId === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => applyPreset(preset.id)}
                          className={`rounded-xl border p-3 text-left transition-colors ${
                            active
                              ? 'border-[#10B981] bg-[#10B981]/10'
                              : 'border-white/10 bg-[#0D121A] hover:border-white/25'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-white">{preset.name}</span>
                            {active && <CheckCircle2 className="h-3.5 w-3.5 text-[#34D399]" />}
                          </div>
                          <p className="mt-1 text-[11px] text-zinc-400">{preset.description}</p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Identity Basics */}
                <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Bot Name</label>
                    <input
                      value={activeConfig.botName}
                      onChange={(e) => setDraftConfig({ ...activeConfig, botName: e.target.value })}
                      className="glass-input min-h-[42px] w-full rounded-xl px-3 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Tone</label>
                    <input
                      value={activeConfig.tone}
                      onChange={(e) => setDraftConfig({ ...activeConfig, tone: e.target.value })}
                      className="glass-input min-h-[42px] w-full rounded-xl px-3 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Language</label>
                    <input
                      value={activeConfig.language}
                      onChange={(e) => setDraftConfig({ ...activeConfig, language: e.target.value })}
                      className="glass-input min-h-[42px] w-full rounded-xl px-3 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Reply Length</label>
                    <select
                      value={activeConfig.responseLength}
                      onChange={(e) =>
                        setDraftConfig({
                          ...activeConfig,
                          responseLength: e.target.value as 'concise' | 'balanced' | 'detailed',
                        })
                      }
                      className="glass-input min-h-[42px] w-full rounded-xl px-3 text-xs text-white"
                    >
                      <option value="concise">Concise (saves AI tokens)</option>
                      <option value="balanced">Balanced</option>
                      <option value="detailed">Detailed</option>
                    </select>
                  </div>
                </div>
              </section>

              {/* Trait Sliders + Archetype Weights */}
              <div className="grid gap-5 lg:grid-cols-2">
                <section className="surface-card rounded-2xl p-4 sm:p-5">
                  <h3 className="font-display text-sm font-semibold text-white">Trait Sliders</h3>
                  <div className="mt-4 space-y-3.5">
                    {SLIDER_META.map((s) => {
                      const val = activeConfig.studio.traitSliders[s.key];
                      return (
                        <label key={s.key} className="block">
                          <div className="mb-1 flex items-center justify-between text-xs">
                            <span className="font-medium text-zinc-200">
                              {s.label} <span className="text-[11px] text-zinc-500">· {s.hint}</span>
                            </span>
                            <span className="font-mono font-semibold tabular-nums text-[#34D399]">{val}%</span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={val}
                            onChange={(e) =>
                              setDraftConfig({
                                ...activeConfig,
                                studio: {
                                  ...activeConfig.studio,
                                  activePresetId: 'custom',
                                  traitSliders: {
                                    ...activeConfig.studio.traitSliders,
                                    [s.key]: Number(e.target.value),
                                  },
                                },
                              })
                            }
                            className="h-2 w-full cursor-pointer accent-[#10B981]"
                          />
                        </label>
                      );
                    })}
                  </div>
                </section>

                <section className="surface-card rounded-2xl p-4 sm:p-5">
                  <h3 className="font-display text-sm font-semibold text-white">Archetype Blend Mixer</h3>
                  <p className="mt-0.5 text-xs text-zinc-400">
                    Combine styles smoothly (for example 70% Smart Friend + 30% Sales Closer).
                  </p>
                  <div className="mt-4 space-y-3">
                    {PERSONALITY_ARCHETYPES.map((arch) => {
                      const val = activeConfig.studio.archetypeWeights[arch.id] ?? 0;
                      return (
                        <label key={arch.id} className="block">
                          <div className="mb-1 flex items-center justify-between text-xs">
                            <span className="font-medium text-zinc-200">{arch.name}</span>
                            <span className="font-mono tabular-nums text-[#38BDF8]">{val}%</span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={5}
                            value={val}
                            onChange={(e) =>
                              setDraftConfig({
                                ...activeConfig,
                                studio: {
                                  ...activeConfig.studio,
                                  activePresetId: 'custom',
                                  archetypeWeights: {
                                    ...activeConfig.studio.archetypeWeights,
                                    [arch.id]: Number(e.target.value),
                                  },
                                },
                              })
                            }
                            className="h-2 w-full cursor-pointer accent-[#38BDF8]"
                          />
                        </label>
                      );
                    })}
                  </div>
                </section>
              </div>

              {/* Personality & Business Cards */}
              <section className="surface-card rounded-2xl p-4 sm:p-6">
                <h3 className="font-display text-sm font-semibold text-white">Personality &amp; Business Cards</h3>
                <div className="mt-4 grid gap-3.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Personality Core Summary</label>
                    <textarea
                      rows={3}
                      value={activeConfig.studio.cards.personalitySummary}
                      onChange={(e) =>
                        setDraftConfig({
                          ...activeConfig,
                          studio: {
                            ...activeConfig.studio,
                            cards: { ...activeConfig.studio.cards, personalitySummary: e.target.value },
                          },
                        })
                      }
                      className="glass-input w-full rounded-xl p-2.5 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Master System Prompt</label>
                    <textarea
                      rows={3}
                      value={activeConfig.systemPrompt}
                      onChange={(e) => setDraftConfig({ ...activeConfig, systemPrompt: e.target.value })}
                      className="glass-input w-full rounded-xl p-2.5 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Products &amp; Prices</label>
                    <textarea
                      rows={2}
                      placeholder="e.g. Black Hoodie KES 2,900 · Delivery Nairobi KES 200"
                      value={activeConfig.studio.cards.productsAndPrices}
                      onChange={(e) =>
                        setDraftConfig({
                          ...activeConfig,
                          studio: {
                            ...activeConfig.studio,
                            cards: { ...activeConfig.studio.cards, productsAndPrices: e.target.value },
                          },
                        })
                      }
                      className="glass-input w-full rounded-xl p-2.5 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Delivery &amp; Payment Details</label>
                    <textarea
                      rows={2}
                      value={activeConfig.studio.cards.deliveryAndPayment}
                      onChange={(e) =>
                        setDraftConfig({
                          ...activeConfig,
                          studio: {
                            ...activeConfig.studio,
                            cards: { ...activeConfig.studio.cards, deliveryAndPayment: e.target.value },
                          },
                        })
                      }
                      className="glass-input w-full rounded-xl p-2.5 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Speaking Style</label>
                    <input
                      value={activeConfig.studio.cards.speakingStyle}
                      onChange={(e) =>
                        setDraftConfig({
                          ...activeConfig,
                          studio: {
                            ...activeConfig.studio,
                            cards: { ...activeConfig.studio.cards, speakingStyle: e.target.value },
                          },
                        })
                      }
                      className="glass-input min-h-[42px] w-full rounded-xl px-3 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Humor Style</label>
                    <input
                      value={activeConfig.studio.cards.humorStyle}
                      onChange={(e) =>
                        setDraftConfig({
                          ...activeConfig,
                          studio: {
                            ...activeConfig.studio,
                            cards: { ...activeConfig.studio.cards, humorStyle: e.target.value },
                          },
                        })
                      }
                      className="glass-input min-h-[42px] w-full rounded-xl px-3 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Do Say (comma-separated)</label>
                    <input
                      value={activeConfig.studio.cards.doSay.join(', ')}
                      onChange={(e) =>
                        setDraftConfig({
                          ...activeConfig,
                          studio: {
                            ...activeConfig.studio,
                            cards: { ...activeConfig.studio.cards, doSay: splitCsvLines(e.target.value) },
                          },
                        })
                      }
                      className="glass-input min-h-[42px] w-full rounded-xl px-3 text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Never Say (comma-separated)</label>
                    <input
                      value={activeConfig.studio.cards.neverSay.join(', ')}
                      onChange={(e) =>
                        setDraftConfig({
                          ...activeConfig,
                          studio: {
                            ...activeConfig.studio,
                            cards: { ...activeConfig.studio.cards, neverSay: splitCsvLines(e.target.value) },
                          },
                        })
                      }
                      className="glass-input min-h-[42px] w-full rounded-xl px-3 text-xs text-white"
                    />
                  </div>
                </div>
              </section>

              {/* Automation, Quiet Hours & Credit Saver */}
              <section className="surface-card rounded-2xl p-4 sm:p-6">
                <h3 className="font-display text-sm font-semibold text-white">Reply Rules, Quiet Hours &amp; Credit Saver</h3>
                <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {(
                    [
                      ['typingIndicatorEnabled', 'Live WhatsApp typing indicator'],
                      ['autoMemoryPdfEnabled', 'Idle AI Memory PDF archiving'],
                      ['textOnlySaverEnabled', 'Text-only free model saver'],
                      ['groupAutoReply', 'Auto-reply inside WhatsApp groups'],
                      ['groupOnlyWhenMentioned', 'Groups: only reply when mentioned'],
                      ['quietHoursEnabled', 'Enable Quiet Hours pause'],
                    ] as const
                  ).map(([key, label]) => (
                    <label
                      key={key}
                      className="flex min-h-[44px] cursor-pointer items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#0D121A] px-3.5 text-xs text-zinc-200"
                    >
                      <span>{label}</span>
                      <input
                        type="checkbox"
                        checked={activeConfig.studio.automation[key]}
                        onChange={(e) =>
                          setDraftConfig({
                            ...activeConfig,
                            studio: {
                              ...activeConfig.studio,
                              automation: { ...activeConfig.studio.automation, [key]: e.target.checked },
                            },
                          })
                        }
                        className="h-4 w-4 accent-[#10B981]"
                      />
                    </label>
                  ))}
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Quiet Start Hour (0–23)</label>
                    <input
                      type="number"
                      min={0}
                      max={23}
                      value={activeConfig.studio.automation.quietStartHour}
                      onChange={(e) =>
                        setDraftConfig({
                          ...activeConfig,
                          studio: {
                            ...activeConfig.studio,
                            automation: { ...activeConfig.studio.automation, quietStartHour: Number(e.target.value) },
                          },
                        })
                      }
                      className="glass-input min-h-[42px] w-full rounded-xl px-3 font-mono text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Quiet End Hour (0–23)</label>
                    <input
                      type="number"
                      min={0}
                      max={23}
                      value={activeConfig.studio.automation.quietEndHour}
                      onChange={(e) =>
                        setDraftConfig({
                          ...activeConfig,
                          studio: {
                            ...activeConfig.studio,
                            automation: { ...activeConfig.studio.automation, quietEndHour: Number(e.target.value) },
                          },
                        })
                      }
                      className="glass-input min-h-[42px] w-full rounded-xl px-3 font-mono text-xs text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">Ignored Numbers (comma-separated)</label>
                    <input
                      placeholder="254712345678, 254700000000"
                      value={ignoredInput}
                      onChange={(e) => setIgnoredInput(e.target.value)}
                      className="glass-input min-h-[42px] w-full rounded-xl px-3 font-mono text-xs text-white"
                    />
                  </div>
                </div>

                {/* Version Snapshots */}
                <div className="mt-5 border-t border-white/10 pt-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      placeholder="Save snapshot label (e.g. Sales V2)"
                      value={snapshotLabel}
                      onChange={(e) => setSnapshotLabel(e.target.value)}
                      className="glass-input min-h-[42px] min-w-[200px] flex-1 rounded-xl px-3 text-xs text-white"
                    />
                    <button
                      type="button"
                      disabled={savingStudio}
                      onClick={() => void saveStudioConfig()}
                      className="neon-glow-btn inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#10B981] px-4 text-xs font-semibold text-[#04120B] disabled:opacity-50"
                    >
                      <History className="h-3.5 w-3.5" /> Save &amp; Snapshot
                    </button>
                  </div>

                  {activeConfig.versions.length > 0 && (
                    <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {activeConfig.versions.slice(0, 6).map((v) => (
                        <div
                          key={v.id}
                          className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#0D121A] px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-white">{v.label}</p>
                            <p className="font-mono text-[10px] text-zinc-500">
                              {new Date(v.createdAt).toLocaleDateString()}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              const snap = v.snapshot || {};
                              setDraftConfig({
                                ...activeConfig,
                                tone: typeof snap.tone === 'string' ? snap.tone : activeConfig.tone,
                                systemPrompt: typeof snap.systemPrompt === 'string' ? snap.systemPrompt : activeConfig.systemPrompt,
                                responseLength: (snap.responseLength as 'concise' | 'balanced' | 'detailed') || activeConfig.responseLength,
                                studio: normalizePersonalityStudio(snap.personalityStudio ?? activeConfig.studio),
                              });
                              setStudioNotice(`Loaded snapshot "${v.label}" — tap Save Changes to activate.`);
                            }}
                            className="shrink-0 rounded-lg border border-white/15 px-2.5 py-1 text-[11px] text-zinc-200 hover:border-[#10B981] hover:text-[#34D399]"
                          >
                            Load
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            </div>
          )}

          {/* BOT CREATOR */}
          {tab === 'creator' && activeConfig && (
            <BotCreatorStudio
              currentProfile={{
                botName: activeConfig.botName,
                tone: activeConfig.tone,
                language: activeConfig.language,
                responseLength: activeConfig.responseLength,
                systemPrompt: activeConfig.systemPrompt,
                welcomeMessage: activeConfig.welcomeMessage,
                studio: activeConfig.studio,
              }}
              readyDocCount={readyDocsCount}
              onApplied={async () => {
                setDraftConfig(null);
                await loadCoreData();
              }}
              onGoToStudio={() => setTab('studio')}
            />
          )}

          {/* TRAINING CHAT */}
          {tab === 'training' && (
            <TrainingChatPanel
              onNotesOrConfigChanged={async () => {
                setDraftConfig(null);
                await loadCoreData();
              }}
            />
          )}

          {/* KNOWLEDGE DOCS */}
          {tab === 'knowledge' && (
            <KnowledgeBaseManager
              docs={docs}
              onRefresh={loadCoreData}
              onGoToPlayground={() => setTab('playground')}
            />
          )}

          {/* PLAYGROUND */}
          {tab === 'playground' && activeConfig && (
            <BotPlayground
              commandPrefix={activeConfig.commandPrefix || '.'}
              readyDocCount={readyDocsCount}
              currentStudio={activeConfig.studio}
              currentTone={activeConfig.tone}
              currentResponseLength={activeConfig.responseLength}
              currentSystemPrompt={activeConfig.systemPrompt}
              versions={activeConfig.versions}
              onApplyPresetOrVariant={(patch) => {
                void saveStudioConfig(
                  {
                    tone: patch.tone ?? activeConfig.tone,
                    responseLength: patch.responseLength ?? activeConfig.responseLength,
                    systemPrompt: patch.systemPrompt ?? activeConfig.systemPrompt,
                    studio: patch.studio ? normalizePersonalityStudio(patch.studio) : activeConfig.studio,
                  },
                  patch.label
                );
              }}
              onSandboxTested={loadCoreData}
            />
          )}

          {/* CONTACTS & MEMORY PDFs */}
          {tab === 'contacts' && (
            <div className="space-y-5">
              <section className="surface-card rounded-2xl p-4 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3.5">
                  <div>
                    <h2 className="flex items-center gap-2 font-display text-base font-semibold text-white">
                      <Contact className="h-4 w-4 text-[#34D399]" /> Auto-Synced WhatsApp Contacts
                    </h2>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      Contacts sync automatically from WhatsApp history, chats, and groups — or import manually below.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={syncingContacts}
                      onClick={() => void handleSyncContacts()}
                      className="neon-glow-btn inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#10B981] px-3.5 text-xs font-semibold text-[#04120B] disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${syncingContacts ? 'animate-spin' : ''}`} />
                      {syncingContacts ? 'Syncing...' : 'Sync from WhatsApp'}
                    </button>
                    <button
                      type="button"
                      disabled={importingContacts}
                      onClick={() => void handlePhonebookImport()}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/15 bg-[#0D121A] px-3.5 text-xs font-semibold text-zinc-200 hover:border-[#38BDF8]"
                    >
                      <Upload className="h-3.5 w-3.5" /> Import from Phone
                    </button>
                  </div>
                </div>

                {contactsNotice && (
                  <p className="mt-3 rounded-xl border border-[#10B981]/35 bg-[#10B981]/10 px-3 py-2 text-xs text-[#34D399]">
                    {contactsNotice}
                  </p>
                )}

                <div className="mt-4 flex flex-col gap-2.5 sm:flex-row sm:items-center">
                  <div className="relative flex-1">
                    <Search className="absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                    <input
                      placeholder="Search name or phone number..."
                      value={contactSearch}
                      onChange={(e) => setContactSearch(e.target.value)}
                      className="glass-input min-h-[42px] w-full rounded-xl pr-3 pl-9 text-xs text-white"
                    />
                  </div>
                  <div className="flex gap-1.5 text-xs">
                    {(['all', 'resolved', 'groups'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setContactFilter(f)}
                        className={`min-h-[40px] rounded-lg px-3 capitalize ${
                          contactFilter === f
                            ? 'bg-[#10B981] font-semibold text-[#04120B]'
                            : 'border border-white/10 bg-[#0D121A] text-zinc-300'
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mt-4 overflow-x-auto rounded-xl border border-white/10 bg-[#0D121A]">
                  {filteredContacts.length === 0 ? (
                    <p className="py-10 text-center text-xs text-zinc-500">
                      No contacts synced yet. Link WhatsApp to auto-sync automatically or paste contacts below.
                    </p>
                  ) : (
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/10 text-[11px] text-zinc-400">
                        <tr>
                          <th className="px-3 py-2.5">Name</th>
                          <th className="px-3 py-2.5">Phone / JID</th>
                          <th className="px-3 py-2.5">Type</th>
                          <th className="px-3 py-2.5 text-right">Status Watch</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.06]">
                        {filteredContacts.slice(0, 100).map((c) => (
                          <tr key={c.id} className="hover:bg-white/[0.02]">
                            <td className="px-3 py-2.5 font-medium text-white">
                              {c.displayName || c.notifyName || 'WhatsApp Contact'}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-zinc-300">
                              {c.phoneNumber ? `+${c.phoneNumber}` : c.primaryJid}
                            </td>
                            <td className="px-3 py-2.5 text-zinc-400">{c.isGroup ? 'Group' : 'Contact'}</td>
                            <td className="px-3 py-2.5 text-right">
                              <select
                                value={c.statusWatchMode || 'default'}
                                onChange={(e) =>
                                  void handleUpdateContactWatch(
                                    c.primaryJid,
                                    e.target.value as 'default' | 'watch' | 'exclude'
                                  )
                                }
                                className="rounded-lg border border-white/15 bg-[#080B10] px-2 py-1 text-[11px] text-zinc-200"
                              >
                                <option value="default">Default</option>
                                <option value="watch">Watch</option>
                                <option value="exclude">Exclude</option>
                              </select>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>

                {/* Manual paste import */}
                <form onSubmit={handlePasteImport} className="mt-4 space-y-2 border-t border-white/10 pt-4">
                  <label className="block text-xs font-medium text-zinc-300">
                    Optional Manual Import (one per line: <code className="text-[#34D399]">Name, +254712345678</code>)
                  </label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <textarea
                      rows={2}
                      placeholder="Alex, +254712345678&#10;Mary, +254798000111"
                      value={importText}
                      onChange={(e) => setImportText(e.target.value)}
                      className="glass-input flex-1 rounded-xl p-2.5 font-mono text-xs text-white"
                    />
                    <button
                      type="submit"
                      disabled={importingContacts}
                      className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-[#10B981]/40 bg-[#10B981]/10 px-4 text-xs font-semibold text-[#34D399] hover:bg-[#10B981] hover:text-[#04120B]"
                    >
                      <Plus className="h-4 w-4" /> Import Lines
                    </button>
                  </div>
                </form>
              </section>

              {/* AI Memory PDFs */}
              <section className="surface-card rounded-2xl p-4 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3.5">
                  <div>
                    <h3 className="flex items-center gap-2 font-display text-base font-semibold text-white">
                      <FileText className="h-4 w-4 text-[#38BDF8]" /> AI Long-Term Memory PDFs
                    </h3>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      Automatically generated while the worker is idle so your bot remembers facts per contact for later replies.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={consolidatingPdfs}
                    onClick={() => void handleConsolidatePdfs()}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#38BDF8]/40 bg-[#38BDF8]/10 px-3.5 text-xs font-semibold text-[#38BDF8] hover:bg-[#38BDF8]/20 disabled:opacity-50"
                  >
                    {consolidatingPdfs ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5" />}
                    Compile Now
                  </button>
                </div>

                {memoryPdfs.length === 0 ? (
                  <p className="py-8 text-center text-xs text-zinc-500">
                    No memory PDFs created yet. As your bot chats with contacts, idle archiving saves downloadable summaries here.
                  </p>
                ) : (
                  <div className="mt-4 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    {memoryPdfs.map((pdf) => (
                      <div key={pdf.id} className="rounded-xl border border-white/10 bg-[#0D121A] p-3.5 text-xs">
                        <p className="truncate font-semibold text-white">{pdf.title}</p>
                        <p className="mt-0.5 truncate text-[11px] text-zinc-400">
                          {pdf.contactName || pdf.remoteJid}
                        </p>
                        <div className="mt-2.5 flex items-center justify-between font-mono text-[10px] tabular-nums text-zinc-500">
                          <span>{pdf.factsCount} facts · {formatBytes(pdf.byteSize)}</span>
                          <span>{new Date(pdf.lastConsolidatedAt).toLocaleDateString()}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDownloadPdf(pdf)}
                          className="mt-3 inline-flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-lg border border-white/15 px-3 text-xs font-semibold text-zinc-200 hover:border-[#10B981] hover:text-[#34D399]"
                        >
                          <Download className="h-3.5 w-3.5" /> Download PDF
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* AUTOMATION: STATUS, VIEW-ONCE, ANTI-DELETE, SCHEDULES */}
          {tab === 'automation' && (
            <section className="surface-card space-y-4 rounded-2xl p-4 sm:p-6">
              <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-1 text-xs">
                {(
                  [
                    ['statuses', 'Statuses', Eye],
                    ['viewonce', 'View-Once Vault', Archive],
                    ['antidelete', 'Anti-Delete Vault', Trash2],
                    ['schedules', 'Schedules', CalendarClock],
                  ] as const
                ).map(([id, label, Icon]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setVaultSub(id)}
                    className={`inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-lg px-3 font-medium ${
                      vaultSub === id
                        ? 'bg-[#10B981] font-semibold text-[#04120B]'
                        : 'border border-white/10 bg-[#0D121A] text-zinc-300'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" /> {label}
                  </button>
                ))}
              </div>

              {autoNotice && (
                <p className="rounded-xl border border-[#10B981]/35 bg-[#10B981]/10 px-3 py-2 text-xs text-[#34D399]">
                  {autoNotice}
                </p>
              )}

              {vaultSub === 'statuses' && (
                <div className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-3">
                    <label className="flex min-h-[44px] items-center justify-between rounded-xl border border-white/10 bg-[#0D121A] px-3 text-xs">
                      <span>Auto-view statuses</span>
                      <input
                        type="checkbox"
                        checked={statusPrefs.autoViewStatus}
                        onChange={(e) => setStatusPrefs({ ...statusPrefs, autoViewStatus: e.target.checked })}
                        className="h-4 w-4 accent-[#10B981]"
                      />
                    </label>
                    <label className="flex min-h-[44px] items-center justify-between rounded-xl border border-white/10 bg-[#0D121A] px-3 text-xs">
                      <span>Auto-react with emoji</span>
                      <input
                        type="checkbox"
                        checked={statusPrefs.autoReactStatus}
                        onChange={(e) => setStatusPrefs({ ...statusPrefs, autoReactStatus: e.target.checked })}
                        className="h-4 w-4 accent-[#10B981]"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => void handleSaveStatusPrefs()}
                      className="neon-glow-btn min-h-[44px] rounded-xl bg-[#10B981] text-xs font-semibold text-[#04120B]"
                    >
                      Save Preferences
                    </button>
                  </div>
                  {statuses.length === 0 ? (
                    <p className="py-8 text-center text-xs text-zinc-500">No recent WhatsApp statuses recorded yet.</p>
                  ) : (
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      {statuses.map((st) => (
                        <div key={st.id} className="rounded-xl border border-white/10 bg-[#0D121A] p-3 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-white">{st.senderName || st.senderPhoneNumber || 'Contact'}</span>
                            <span className="font-mono text-[10px] text-[#34D399]">
                              {st.reactedEmoji ? `Reacted ${st.reactedEmoji}` : st.viewedByBot ? 'Viewed' : st.mediaType}
                            </span>
                          </div>
                          {(st.textContent || st.caption) && (
                            <p className="mt-1.5 text-zinc-300">{st.textContent || st.caption}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {vaultSub === 'viewonce' && (
                viewOnce.length === 0 ? (
                  <p className="py-8 text-center text-xs text-zinc-500">No view-once items captured yet.</p>
                ) : (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {viewOnce.map((item) => (
                      <div key={item.id} className="rounded-xl border border-white/10 bg-[#0D121A] p-3 text-xs">
                        <p className="font-semibold text-white">{item.senderName || item.chatJid}</p>
                        <p className="mt-0.5 text-[11px] uppercase text-[#38BDF8]">{item.mediaType}</p>
                        {item.caption && <p className="mt-1 text-zinc-300">{item.caption}</p>}
                      </div>
                    ))}
                  </div>
                )
              )}

              {vaultSub === 'antidelete' && (
                antiDelete.length === 0 ? (
                  <p className="py-8 text-center text-xs text-zinc-500">No deleted messages recovered yet.</p>
                ) : (
                  <div className="space-y-2">
                    {antiDelete.map((item) => (
                      <div key={item.id} className="rounded-xl border border-white/10 bg-[#0D121A] p-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-white">{item.senderName || item.chatLabel || item.chatJid}</span>
                          <span className="font-mono text-[10px] text-zinc-500">
                            {new Date(item.createdAt).toLocaleString()}
                          </span>
                        </div>
                        <p className="mt-1 text-zinc-300">{item.textContent || `[${item.mediaType}]`}</p>
                      </div>
                    ))}
                  </div>
                )
              )}

              {vaultSub === 'schedules' && (
                <div className="space-y-4">
                  <form onSubmit={handleCreateSchedule} className="grid gap-2.5 sm:grid-cols-12">
                    <input
                      placeholder="Phone (2547...)"
                      value={newSchedTo}
                      onChange={(e) => setNewSchedTo(e.target.value)}
                      className="glass-input min-h-[42px] rounded-xl px-3 font-mono text-xs text-white sm:col-span-3"
                    />
                    <input
                      type="datetime-local"
                      value={newSchedAt}
                      onChange={(e) => setNewSchedAt(e.target.value)}
                      className="glass-input min-h-[42px] rounded-xl px-3 font-mono text-xs text-white sm:col-span-3"
                    />
                    <input
                      placeholder="Message to send..."
                      value={newSchedText}
                      onChange={(e) => setNewSchedText(e.target.value)}
                      className="glass-input min-h-[42px] rounded-xl px-3 text-xs text-white sm:col-span-4"
                    />
                    <button
                      type="submit"
                      className="neon-glow-btn min-h-[42px] rounded-xl bg-[#10B981] text-xs font-semibold text-[#04120B] sm:col-span-2"
                    >
                      Schedule
                    </button>
                  </form>

                  {schedules.length === 0 ? (
                    <p className="py-6 text-center text-xs text-zinc-500">No scheduled messages queued.</p>
                  ) : (
                    <div className="space-y-2">
                      {schedules.map((s) => (
                        <div key={s.id} className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#0D121A] p-3 text-xs">
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-white">{s.content}</p>
                            <p className="font-mono text-[11px] text-zinc-400">
                              {s.remoteJid} · {new Date(s.sendAt).toLocaleString()} · {s.status}
                            </p>
                          </div>
                          {s.status === 'pending' && (
                            <button
                              type="button"
                              onClick={() => void handleCancelSchedule(s.id)}
                              className="shrink-0 rounded-lg border border-red-900/60 px-2.5 py-1 text-[11px] text-red-300"
                            >
                              Cancel
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {/* BILLING */}
          {tab === 'billing' && (
            <section className="space-y-4">
              <div
                className={`rounded-2xl p-5 ${
                  subState?.effectiveStatus === 'deactivated'
                    ? 'surface-card border border-red-900/60 bg-red-950/20'
                    : subState?.effectiveStatus === 'expired'
                      ? 'surface-card border border-amber-700/50 bg-amber-950/15'
                      : 'surface-card-accent'
                }`}
              >
                <p
                  className={`font-mono text-[11px] uppercase ${
                    subState?.effectiveStatus === 'deactivated'
                      ? 'text-red-400'
                      : subState?.effectiveStatus === 'expired'
                        ? 'text-amber-300'
                        : 'text-[#34D399]'
                  }`}
                >
                  {subState?.effectiveStatus === 'deactivated'
                    ? 'Subscription Deactivated'
                    : subState?.effectiveStatus === 'expired'
                      ? 'Subscription Expired'
                      : 'Active Plan'}
                </p>
                <h2 className="mt-1 font-display text-xl font-semibold text-white">
                  {activeSub
                    ? `${activeSub.planName} — KES ${activeSub.priceKes.toLocaleString()}`
                    : subState && subState.effectiveStatus !== 'none'
                      ? `${subState.planName} — KES ${subState.priceKes.toLocaleString()}`
                      : 'Free Starter — KES 0'}
                </h2>
                <p className="mt-1 text-xs text-zinc-300">
                  {subState?.effectiveStatus === 'deactivated'
                    ? 'Your subscription has been deactivated by an administrator. Renew below or contact support to reactivate.'
                    : subState?.effectiveStatus === 'expired'
                      ? `Your plan expired${subState.currentPeriodEnd ? ` on ${new Date(subState.currentPeriodEnd).toLocaleDateString()}` : ''}. Choose a plan below to renew instantly via M-Pesa.`
                      : activeSub?.currentPeriodEnd
                        ? `Active until ${new Date(activeSub.currentPeriodEnd).toLocaleDateString()} (${activeSub.daysRemaining ?? subState?.daysRemaining ?? 0} days left) · ${activeSub.monthlyMessageLimit.toLocaleString()} messages / ${activeSub.durationDays}d.`
                        : 'Includes 24/7 Railway cloud hosting and verified $0 text-only OpenRouter routing so no AI credits are wasted.'}
                </p>
              </div>

              {(checkoutPlan || stkState) && (
                <div className="surface-card space-y-3 rounded-2xl border border-[#10B981]/35 p-4 sm:p-5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display text-sm font-semibold text-white">
                      M-Pesa STK Push — {stkState?.planName || checkoutPlan?.name}
                    </h3>
                    <button
                      type="button"
                      onClick={() => {
                        setCheckoutPlan(null);
                        setStkState(null);
                        setStkError('');
                      }}
                      className="rounded-lg border border-white/15 px-2.5 py-1 text-[11px] text-zinc-300 hover:border-white/30"
                    >
                      Close
                    </button>
                  </div>

                  {!stkState && checkoutPlan && (
                    <form onSubmit={handleStartLipwaStk} className="flex flex-col gap-3 sm:flex-row sm:items-end">
                      <div className="flex-1">
                        <label className="mb-1 block text-zinc-400">
                          M-Pesa Phone Number (Amount: KES {checkoutPlan.priceKes.toLocaleString()})
                        </label>
                        <input
                          type="tel"
                          required
                          placeholder="07XXXXXXXX"
                          value={mpesaPhone}
                          onChange={(e) => setMpesaPhone(e.target.value)}
                          className="glass-input min-h-[42px] w-full rounded-xl px-3 font-mono text-white"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={stkBusy}
                        className="neon-glow-btn min-h-[42px] rounded-xl bg-[#10B981] px-5 font-semibold text-[#04120B] disabled:opacity-50"
                      >
                        {stkBusy ? 'Sending Prompt…' : 'Send M-Pesa Prompt'}
                      </button>
                    </form>
                  )}

                  {stkError && (
                    <p className="rounded-xl border border-red-900/50 bg-red-950/30 px-3 py-2 text-red-300">
                      {stkError}
                    </p>
                  )}

                  {stkState && (() => {
                    const elapsed = Math.max(0, (stkClockMs || Date.now()) - stkState.startedAt);
                    const leftMs = Math.max(0, stkState.verifyWindowMs - elapsed);
                    const pct = Math.min(100, Math.max(0, (leftMs / stkState.verifyWindowMs) * 100));
                    const leftSec = Math.ceil(leftMs / 1000);
                    return (
                      <div className="space-y-2.5">
                        {stkState.status === 'PENDING' && (
                          <>
                            <p className="text-zinc-200">
                              Check your phone (<span className="font-mono">{stkState.phone}</span>) and enter your M-Pesa PIN for{' '}
                              <span className="font-mono font-semibold text-[#34D399]">KES {stkState.amountKes.toLocaleString()}</span>.
                            </p>
                            <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/10">
                              <div
                                className="h-full bg-[#10B981] transition-[width] duration-200"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <p className="flex items-center justify-between font-mono text-[11px] text-zinc-400">
                              <span>Verifying payment automatically…</span>
                              <span className="tabular-nums text-[#34D399]">{leftSec}s left</span>
                            </p>
                          </>
                        )}
                        {stkState.status === 'PAID' && (
                          <div className="rounded-xl border border-[#10B981]/40 bg-[#10B981]/10 p-3 text-[#34D399]">
                            <p className="font-semibold">Payment confirmed — {stkState.planName} is now active.</p>
                            {stkState.receiptNumber && (
                              <p className="mt-1 font-mono text-[11px] text-white">Receipt: {stkState.receiptNumber}</p>
                            )}
                          </div>
                        )}
                        {(stkState.status === 'EXPIRED' || stkState.status === 'FAILED') && (
                          <p className="rounded-xl border border-amber-500/35 bg-amber-950/25 p-3 text-amber-200">
                            No confirmation received in time (cancelled or timed out). Close and try again when ready.
                          </p>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {plans.map((p) => {
                  const isCurrent = activeSub ? activeSub.planId === p.id : p.priceKes === 0;
                  return (
                    <div key={p.id} className="surface-card flex flex-col justify-between rounded-2xl p-4 text-xs">
                      <div>
                        <p className="font-display text-sm font-semibold text-white">{p.name}</p>
                        <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-[#34D399]">
                          {p.priceKes === 0 ? 'Free' : `KES ${p.priceKes.toLocaleString()}`}
                        </p>
                        <p className="mt-1.5 text-zinc-400">{p.description}</p>
                        <p className="mt-2 font-mono text-[11px] text-zinc-300">
                          {p.monthlyMessageLimit.toLocaleString()} msgs / {p.durationDays}d
                        </p>
                      </div>
                      {p.priceKes > 0 && lipwaEnabled ? (
                        <button
                          type="button"
                          onClick={() => {
                            setCheckoutPlan(p);
                            setStkState(null);
                            setStkError('');
                          }}
                          className="neon-glow-btn mt-4 inline-flex min-h-[38px] items-center justify-center rounded-xl bg-[#10B981] font-semibold text-[#04120B]"
                        >
                          {isCurrent ? 'Renew with M-Pesa' : 'Pay with M-Pesa'}
                        </button>
                      ) : (
                        <a
                          href={`https://wa.me/254746100508?text=${encodeURIComponent(`Hello Ultimate Bot, I would like to activate ${p.name}.`)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-4 inline-flex min-h-[38px] items-center justify-center rounded-xl border border-white/15 bg-[#0D121A] font-semibold text-zinc-200 hover:border-[#10B981] hover:text-[#34D399]"
                        >
                          {isCurrent ? 'Current Tier' : 'Request Upgrade'}
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* SETTINGS */}
          {tab === 'settings' && (
            <div className="grid gap-5 lg:grid-cols-2">
              <section className="surface-card space-y-4 rounded-2xl p-4 sm:p-6">
                <h2 className="font-display text-base font-semibold text-white">Change Password</h2>
                {mustSetPassword && (
                  <p className="rounded-xl border border-amber-500/35 bg-amber-950/25 px-3 py-2 text-xs text-amber-200">
                    Please set a new password now to finish securing your recovered account.
                  </p>
                )}
                <form onSubmit={handleChangePassword} className="space-y-3 text-xs">
                  {!mustSetPassword && (
                    <div>
                      <label className="mb-1 block text-zinc-400">Current Password</label>
                      <input
                        type="password"
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                        className="glass-input min-h-[42px] w-full rounded-xl px-3 text-white"
                      />
                    </div>
                  )}
                  <div>
                    <label className="mb-1 block text-zinc-400">New Password (6+ chars)</label>
                    <input
                      type="password"
                      required
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="glass-input min-h-[42px] w-full rounded-xl px-3 text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-zinc-400">Confirm New Password</label>
                    <input
                      type="password"
                      required
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="glass-input min-h-[42px] w-full rounded-xl px-3 text-white"
                    />
                  </div>
                  {pwNotice && <p className="text-[#34D399]">{pwNotice}</p>}
                  {pwError && <p className="text-red-400">{pwError}</p>}
                  <button
                    type="submit"
                    disabled={savingPw}
                    className="neon-glow-btn inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#10B981] px-4 font-semibold text-[#04120B] disabled:opacity-50"
                  >
                    {savingPw ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                    Update Password
                  </button>
                </form>
              </section>

              <section className="surface-card space-y-4 rounded-2xl p-4 sm:p-6">
                <h2 className="font-display text-base font-semibold text-white">Bot &amp; Display Preferences</h2>
                {activeConfig && (
                  <div className="grid gap-3 sm:grid-cols-2 text-xs">
                    <div>
                      <label className="mb-1 block text-zinc-400">Command Prefix</label>
                      <input
                        maxLength={3}
                        value={activeConfig.commandPrefix}
                        onChange={(e) => setDraftConfig({ ...activeConfig, commandPrefix: e.target.value || '.' })}
                        className="glass-input min-h-[42px] w-full rounded-xl px-3 font-mono text-white"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-zinc-400">Bot Mode</label>
                      <select
                        value={activeConfig.botMode}
                        onChange={(e) =>
                          setDraftConfig({ ...activeConfig, botMode: e.target.value as 'public' | 'private' })
                        }
                        className="glass-input min-h-[42px] w-full rounded-xl px-3 text-white"
                      >
                        <option value="public">Public (replies to all chats)</option>
                        <option value="private">Private (owner &amp; allowed)</option>
                      </select>
                    </div>
                  </div>
                )}
                {activeConfig && (
                  <button
                    type="button"
                    disabled={savingStudio}
                    onClick={() => void saveStudioConfig()}
                    className="min-h-[40px] rounded-xl border border-[#10B981]/40 bg-[#10B981]/10 px-4 text-xs font-semibold text-[#34D399]"
                  >
                    Save Prefix &amp; Mode
                  </button>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
                  <TextSizeControl />
                  <PWAInstallButton />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-4">
                  <div className="text-xs">
                    <p className="font-semibold text-white">{user.fullName}</p>
                    <p className="font-mono text-[11px] text-zinc-400">{user.phone || user.email}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onLogout()}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-red-900/60 bg-red-950/30 px-4 text-xs font-semibold text-red-300"
                  >
                    <LogOut className="h-3.5 w-3.5" /> Sign Out
                  </button>
                </div>
              </section>

              <section className="surface-card rounded-2xl p-4 text-xs text-zinc-400 sm:p-5 lg:col-span-2">
                <p className="flex items-center gap-2 font-semibold text-white">
                  <Bot className="h-4 w-4 text-[#34D399]" /> Always-Online Railway Node Worker
                </p>
                <p className="mt-1">
                  Your WhatsApp session and AI settings are persisted in PostgreSQL and executed continuously by the Railway leader process with exponential reconnect backoff and atomic leader leases.
                </p>
              </section>
            </div>
          )}
        </main>
      </div>

      <MobileBottomNav
        items={mobileNavItems}
        activeKey={mobileNavItems.some((m) => m.key === tab) ? tab : 'settings'}
        onSelect={(key) => setTab(key as CustomerTab)}
      />
    </div>
  );
}
