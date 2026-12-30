import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowRight,
  Bot,
  Check,
  CreditCard,
  Download,
  Globe,
  HelpCircle,
  Home,
  Layers,
  MessageCircle,
  MessageSquare,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import MarkdownRenderer from './MarkdownRenderer';
import MobileBottomNav from './MobileBottomNav';
import { PWAInstallButton } from './PWAInstallButton';
import heroBotShowcase from '../assets/images/hero_bot_showcase.jpg';
import aiTrainingCore from '../assets/images/ai_training_core.jpg';

interface LandingProps {
  isAuthenticated: boolean;
  isAdmin: boolean;
  onNavigate: (view: 'landing' | 'login' | 'register' | 'dashboard' | 'admin') => void;
}

interface PublicPlan {
  id: string;
  name: string;
  description: string;
  priceKes: number;
  durationDays: number;
  monthlyMessageLimit: number;
}

const DEFAULT_SHOWCASE_PLANS: PublicPlan[] = [
  {
    id: 'free-starter',
    name: 'Free Starter',
    description: 'Included automatically on signup · Always-online 24/7 bot',
    priceKes: 0,
    durationDays: 365,
    monthlyMessageLimit: 300,
  },
  {
    id: 'starter',
    name: 'Starter Plan',
    description: 'For solo sellers & side hustles',
    priceKes: 999,
    durationDays: 30,
    monthlyMessageLimit: 2500,
  },
  {
    id: 'pro',
    name: 'Pro Automation',
    description: 'For active shops & service teams',
    priceKes: 2499,
    durationDays: 30,
    monthlyMessageLimit: 15000,
  },
  {
    id: 'enterprise',
    name: 'Enterprise Scale',
    description: 'For high-volume customer desks',
    priceKes: 5999,
    durationDays: 30,
    monthlyMessageLimit: 100000,
  },
];

const PERSONA_PREVIEWS = [
  {
    id: 'smart_assistant',
    name: 'Smart Assistant (Default)',
    tagline: 'Natural, quick, and helpful for everyday customer questions and bookings.',
    userSample: 'Hi, do you still have those black hoodies in stock and how fast is delivery?',
    botSample:
      'Yes, the **Black Midnight Hoodie (KES 2,900)** is in stock today.\n- Same-day Nairobi delivery (`KES 200`), overnight countrywide\n- Heavyweight cotton fleece, pre-shrunk\n\nSend your area or estate and I can share payment details right away.',
  },
  {
    id: 'sales',
    name: 'Sales & M-Pesa Closer',
    tagline: 'Turns casual WhatsApp DMs into confirmed orders and M-Pesa payments.',
    userSample: 'How much is the 3-piece skincare kit and do you deliver to Westlands?',
    botSample:
      '**3-Piece Daily Glow Kit — KES 2,850**\n- Same-day rider to Westlands: **KES 200**\n- Includes Cleanser, Vitamin C Serum & Barrier Cream\n\nWould you like me to reserve a set and send the M-Pesa prompt to this number?',
  },
  {
    id: 'kenyan_shop',
    name: 'Kenyan Shopkeeper (EN / SW)',
    tagline: 'Warm local hospitality fluent in English and natural Swahili.',
    userSample: 'Mambo! Sneakers za size 42 bado ziko stock?',
    botSample:
      'Karibu sana! **Ndiyo, size 42 ziko tayari** (`KES 3,400`).\n- Tunatuma Nairobi siku hiyo hiyo na mikoani overnight\n- Tuma location yako au namba ya M-Pesa tukamilishe order yako.',
  },
  {
    id: 'witty_creator',
    name: 'Fun & Witty Creator',
    tagline: 'Upbeat, personable voice shaped by your personality cards and music vibe.',
    userSample: 'What makes this better than replying to every DM by hand?',
    botSample:
      'You get your evenings back while every DM gets a real answer in seconds.\n- Follows your 20 Personality Cards & memory notes\n- Looks up live links with `!search` & `!dl`\n- Sounds like your team—never stiff or scripted.',
  },
  {
    id: 'tech_mentor',
    name: 'Tech & Ideas Mentor',
    tagline: 'Sharp conversational partner shaped by prompting, hobbies, and custom cards.',
    userSample: 'How should I tell my bot to handle late-night WhatsApp enquiries?',
    botSample:
      'Tell your bot in plain words or drop it into your **Business Rules** card:\n- Reply warmly in 2 short lines with prices & M-Pesa steps\n- Turn on **Quiet Hours** overnight if you want manual follow-up\n- Mix **70% Smart Friend + 30% Sales Closer** in Personality Studio.',
  },
];

const WHATSAPP_SUPPORT_URL =
  'https://wa.me/254746100508?text=Hello%20Ultimate%20Bot%20Support%2C%20I%20would%20like%20help%20getting%20started.';

export default function LandingView({ isAuthenticated, isAdmin, onNavigate }: LandingProps) {
  const [plans, setPlans] = useState<PublicPlan[]>(DEFAULT_SHOWCASE_PLANS);
  const [activePersonaId, setActivePersonaId] = useState<string>('smart_assistant');
  const [mobileSection, setMobileSection] = useState<string>('home');

  useEffect(() => {
    apiFetch<{ plans: PublicPlan[] }>('/api/plans')
      .then((res) => {
        if (Array.isArray(res.plans) && res.plans.length > 0) {
          setPlans(res.plans);
        }
      })
      .catch(() => {
        // Keep clean fallback cards
      });
  }, []);

  const activePersona =
    PERSONA_PREVIEWS.find((p) => p.id === activePersonaId) ?? PERSONA_PREVIEWS[0];

  function handleMobileNavSelect(key: string) {
    setMobileSection(key);
    if (key === 'start') {
      onNavigate(isAuthenticated ? (isAdmin ? 'admin' : 'dashboard') : 'register');
      return;
    }
    const targetId = key === 'home' ? 'hero-top' : key;
    document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth' });
  }

  return (
    <div id="hero-top" className="relative min-h-screen overflow-x-clip bg-[#080B10] bg-[radial-gradient(ellipse_80%_35%_at_50%_-5%,rgba(16,185,129,0.12),transparent_60%)] pb-24 text-[#F1F5F9] lg:pb-0">
      {/* Sticky Top Bar */}
      <header className="sticky-chrome pt-safe sticky top-0 z-30 border-x-0 border-t-0">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-3.5 sm:h-16 sm:gap-3 sm:px-6">
          <button
            type="button"
            onClick={() => onNavigate('landing')}
            className="flex min-w-0 shrink-0 items-center gap-2 text-left whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#10B981]"
          >
            <img
              src="/icon.svg"
              alt="Ultimate Bot"
              className="h-8 w-8 rounded-xl shadow-[0_4px_14px_rgba(16,185,129,0.25)] sm:h-9 sm:w-9"
            />
            <span className="font-display text-base font-semibold tracking-tight text-white sm:text-lg">
              Ultimate Bot
            </span>
          </button>

          <nav className="hidden items-center gap-6 text-sm font-medium text-[#CBD5E1] lg:flex">
            <a href="#how-to-start" className="shrink-0 whitespace-nowrap transition-colors hover:text-[#34D399]">
              How It Works
            </a>
            <a href="#skills" className="shrink-0 whitespace-nowrap transition-colors hover:text-[#34D399]">
              Features
            </a>
            <a href="#training" className="shrink-0 whitespace-nowrap transition-colors hover:text-[#34D399]">
              Cards &amp; Prompting
            </a>
            <a href="#personas" className="shrink-0 whitespace-nowrap transition-colors hover:text-[#34D399]">
              Styles
            </a>
            <a href="#plans" className="shrink-0 whitespace-nowrap transition-colors hover:text-[#34D399]">
              Pricing
            </a>
          </nav>

          <div className="flex shrink-0 items-center gap-2">

            {isAuthenticated ? (
              <button
                type="button"
                onClick={() => onNavigate(isAdmin ? 'admin' : 'dashboard')}
                className="neon-glow-btn min-h-[40px] shrink-0 whitespace-nowrap rounded-xl bg-[#10B981] px-4 py-2 text-xs font-semibold text-[#04120B] transition-colors hover:bg-[#34D399] sm:text-sm"
              >
                Open Studio
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('login')}
                  className="min-h-[40px] shrink-0 whitespace-nowrap rounded-xl border border-slate-400/20 bg-[#10151D] px-3.5 py-2 text-xs font-medium text-[#E2E8F0] transition-colors hover:border-emerald-500/50 sm:text-sm"
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('register')}
                  className="neon-glow-btn min-h-[40px] shrink-0 whitespace-nowrap rounded-xl bg-[#10B981] px-4 py-2 text-xs font-semibold text-[#04120B] transition-colors hover:bg-[#34D399] sm:text-sm"
                >
                  Get Started
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-6xl px-4 sm:px-6">
        {/* Intro Hero */}
        <section className="grid gap-8 border-b border-slate-400/15 py-9 sm:py-14 lg:grid-cols-12 lg:items-stretch lg:gap-10">
          <motion.div
            initial={{ opacity: 1, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
            className="flex min-w-0 flex-col justify-between space-y-5 sm:space-y-6 lg:col-span-7"
          >
            <div className="space-y-4">
              <p className="font-mono text-[11px] font-semibold tracking-wider uppercase text-[#34D399] sm:text-xs">
                Free Plan on Signup · 24/7 Cloud Bot · Phone &amp; QR Pairing
              </p>
              <h1 className="max-w-2xl text-balance font-display text-3xl leading-[1.08] font-bold tracking-tight text-white sm:text-5xl lg:text-[3.4rem]">
                WhatsApp Replies That Sound Like You
              </h1>
              <p className="max-w-xl text-sm leading-relaxed text-[#CBD5E1] sm:text-lg">
                Link your WhatsApp number once and stay connected 24/7—even when your phone goes offline. Shape your
                bot&apos;s personality in plain words, tune 20 behavior cards, sync contacts automatically, and reply
                round the clock.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => onNavigate(isAuthenticated ? (isAdmin ? 'admin' : 'dashboard') : 'register')}
                className="neon-glow-btn inline-flex min-h-[48px] w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-[#10B981] px-5 py-3 text-sm font-semibold text-[#04120B] transition-colors hover:bg-[#34D399] sm:w-auto sm:px-6"
              >
                {isAuthenticated ? 'Go to My Bot' : 'Create Free Account'}
                <ArrowRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('login')}
                className="surface-card min-h-[48px] w-full whitespace-nowrap rounded-xl px-5 py-3 text-sm font-medium text-[#E2E8F0] transition-colors hover:border-emerald-500/50 sm:w-auto"
              >
                Sign In With Phone
              </button>
              <PWAInstallButton />
            </div>
          </motion.div>

          {/* Right Showcase Card */}
          <motion.div
            initial={{ opacity: 1, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.35, delay: 0.05, ease: [0.16, 1, 0.3, 1] }}
            className="surface-card-accent flex min-w-0 flex-col justify-between overflow-hidden rounded-2xl lg:col-span-5"
          >
            <div className="relative h-40 w-full overflow-hidden border-b border-slate-400/15 sm:h-44">
              <img
                src={heroBotShowcase}
                alt="Ultimate Bot WhatsApp Automation Visual"
                className="h-full w-full object-cover object-center opacity-85"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#0B0F16] via-[#0B0F16]/45 to-transparent" />
              <div className="absolute inset-x-4 bottom-3 flex items-center justify-between sm:inset-x-5">
                <div>
                  <p className="text-[11px] font-semibold text-[#34D399]">Quick Start Checklist</p>
                  <p className="font-display text-base font-semibold text-white sm:text-lg">Go Live in 4 Steps</p>
                </div>
                <img
                  src="/icon.svg"
                  alt="Ultimate Bot Emblem"
                  className="h-9 w-9 rounded-xl shadow-[0_4px_16px_rgba(16,185,129,0.28)] sm:h-10 sm:w-10"
                />
              </div>
            </div>

            <div className="flex flex-1 flex-col justify-between p-4 sm:p-6">
              <ol className="space-y-3 text-xs text-[#CBD5E1] sm:text-sm">
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-xs font-semibold text-[#34D399]">01</span>
                  <span>Sign up using only your mobile number and a password—no email needed.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-xs font-semibold text-[#34D399]">02</span>
                  <span>Tap Get Pairing Code (or scan QR) inside WhatsApp → Linked Devices.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-xs font-semibold text-[#34D399]">03</span>
                  <span>Tell your bot its personality, shape 20 custom cards, and add quick FAQ memory cards.</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="font-mono text-xs font-semibold text-[#34D399]">04</span>
                  <span>Free plan included on signup — pay via M-Pesa anytime to upgrade and get reconnected instantly.</span>
                </li>
              </ol>

              <div className="mt-4 border-t border-slate-400/15 pt-3 text-xs text-[#94A3B8]">
                Always online 24/7 · Phone &amp; QR linking · Cards &amp; Prompting · Installable app
              </div>
            </div>
          </motion.div>
        </section>

        {/* How to Start */}
        <section id="how-to-start" className="grid gap-4 border-b border-slate-400/15 py-10 sm:gap-6 sm:py-14 md:grid-cols-3">
          <div className="surface-card rounded-2xl p-4 sm:p-6">
            <Smartphone className="h-5 w-5 text-[#34D399]" />
            <h2 className="mt-3 text-base font-semibold text-white sm:mt-4 sm:text-lg">1. Link Once, Stay Online 24/7</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-[#94A3B8]">
              Scan the QR code or use an 8-character phone code in WhatsApp Linked Devices. Your bot stays connected
              even if your phone or app goes offline.
            </p>
          </div>
          <div className="surface-card rounded-2xl p-4 sm:p-6">
            <Sparkles className="h-5 w-5 text-[#34D399]" />
            <h2 className="mt-3 text-base font-semibold text-white sm:mt-4 sm:text-lg">2. Train With Cards &amp; Prompting</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-[#94A3B8]">
              Tell your bot its personality in plain chat, mix archetypes &amp; voice dials, save FAQ &amp; memory cards,
              and test live in the sandbox.
            </p>
          </div>
          <div className="surface-card rounded-2xl p-4 sm:p-6">
            <MessageSquare className="h-5 w-5 text-[#34D399]" />
            <h2 className="mt-3 text-base font-semibold text-white sm:mt-4 sm:text-lg">3. Instant M-Pesa Reconnection</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-[#94A3B8]">
              Your Free Plan starts immediately on signup. Need more monthly replies? Pay via M-Pesa — get reconnected
              instantly on your phone.
            </p>
          </div>
        </section>

        {/* Bot Capabilities */}
        <section id="skills" className="border-b border-slate-400/15 py-10 sm:py-14">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold text-[#34D399]">Everyday Capabilities</p>
            <h2 className="mt-1 font-display text-xl font-semibold text-white sm:text-2xl">
              Search, Summarize Links, Recall Saved Cards &amp; Take Orders on WhatsApp
            </h2>
            <p className="mt-2 text-sm text-[#94A3B8]">
              Turn any capability on or off whenever you want—replies stay crisp, readable, and easy to follow on mobile.
            </p>
          </div>

          <div className="mt-6 grid gap-3.5 sm:mt-8 sm:grid-cols-2 sm:gap-5 lg:grid-cols-4">
            <div className="surface-card rounded-2xl p-4 sm:p-5">
              <Globe className="h-5 w-5 text-[#34D399]" />
              <h3 className="mt-3 text-sm font-semibold text-white">Live Web Search</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#94A3B8]">
                Type <span className="font-mono text-[#34D399]">!search</span> or ask for current prices, news, or
                exchange rates to get fast answers with links.
              </p>
            </div>
            <div className="surface-card rounded-2xl p-4 sm:p-5">
              <Download className="h-5 w-5 text-[#34D399]" />
              <h3 className="mt-3 text-sm font-semibold text-white">Link &amp; Media Helper</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#94A3B8]">
                Send <span className="font-mono text-[#34D399]">!dl &lt;url&gt;</span> or paste any public link to
                summarize pages and pull direct file links.
              </p>
            </div>
            <div className="surface-card rounded-2xl p-4 sm:p-5">
              <Bot className="h-5 w-5 text-[#34D399]" />
              <h3 className="mt-3 text-sm font-semibold text-white">Natural Reply Styles</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#94A3B8]">
                Blend archetypes like Chill Friend, Sales Closer, or Kenyan Shopkeeper and tune Sheng, humour, and pacing.
              </p>
            </div>
            <div className="surface-card rounded-2xl p-4 sm:p-5">
              <ShieldCheck className="h-5 w-5 text-[#34D399]" />
              <h3 className="mt-3 text-sm font-semibold text-white">Full Control</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#94A3B8]">
                Set quiet hours, ignored numbers, group chat rules, custom greetings, and pause replies anytime in one tap.
              </p>
            </div>
          </div>
        </section>

        {/* Train With Cards & Prompting Showcase */}
        <section id="training" className="border-b border-slate-400/15 py-10 sm:py-14">
          <div className="grid gap-6 lg:grid-cols-12 lg:items-center lg:gap-8">
            <div className="surface-card-accent min-w-0 overflow-hidden rounded-2xl lg:col-span-5">
              <div className="relative h-56 w-full sm:h-72">
                <img
                  src={aiTrainingCore}
                  alt="AI Personality Cards and Conversational Prompting"
                  className="h-full w-full object-cover object-center"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#080B10] via-[#080B10]/30 to-transparent" />
                <div className="absolute inset-x-4 bottom-3.5 flex items-center justify-between gap-2 sm:inset-x-5">
                  <span className="font-mono text-xs font-semibold text-[#34D399]">
                    20 CARDS · PROMPTING · ARCHETYPES · MEMORY
                  </span>
                  <img src="/icon.svg" alt="" className="h-7 w-7 shrink-0 rounded-lg" />
                </div>
              </div>
            </div>

            <div className="min-w-0 space-y-4 sm:space-y-5 lg:col-span-7">
              <p className="text-xs font-semibold text-[#34D399]">No Files or Code Needed</p>
              <h2 className="font-display text-xl font-semibold text-white sm:text-3xl">
                Tell Your Bot Your Personality — With Cards &amp; Prompting
              </h2>
              <p className="text-sm leading-relaxed text-[#94A3B8]">
                Skip complex uploads. Describe your bot&apos;s vibe in plain words, customize 20 interactive behavior cards,
                and add bite-sized FAQ &amp; memory cards so it replies accurately on WhatsApp.
              </p>

              <div className="grid gap-3.5 sm:grid-cols-2 sm:gap-4">
                <div className="surface-card rounded-xl p-4">
                  <Layers className="h-4 w-4 text-[#34D399]" />
                  <p className="mt-2 text-xs font-semibold text-white">20 Personality &amp; Memory Cards</p>
                  <p className="mt-1 text-xs text-[#94A3B8]">
                    Shape slang &amp; Sheng expressions, music vibe, forbidden phrases, pricing FAQs, and reply starters.
                  </p>
                </div>
                <div className="surface-card rounded-xl p-4">
                  <SlidersHorizontal className="h-4 w-4 text-[#38BDF8]" />
                  <p className="mt-2 text-xs font-semibold text-white">Tell &amp; Prompt Anytime</p>
                  <p className="mt-1 text-xs text-[#94A3B8]">
                    Just type what you want—&ldquo;be witty, warm, and short&rdquo;—and preview changes live before going live.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Interactive Persona & Markdown Preview */}
        <section id="personas" className="border-b border-slate-400/15 py-10 sm:py-14">
          <div className="grid gap-6 lg:grid-cols-12 lg:items-center lg:gap-8">
            <div className="min-w-0 space-y-3.5 lg:col-span-5">
              <p className="text-xs font-semibold text-[#34D399]">Reply Styles</p>
              <h2 className="font-display text-xl font-semibold text-white sm:text-2xl">
                Pick a Voice Customers Trust
              </h2>
              <p className="text-sm text-[#94A3B8]">
                Preview sample chats below, or customize your tone, music rhythm, and instructions from your dashboard.
              </p>

              <div className="space-y-2 pt-1">
                {PERSONA_PREVIEWS.map((p) => {
                  const selected = p.id === activePersona.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setActivePersonaId(p.id)}
                      className={`min-w-0 w-full rounded-xl p-3 text-left transition-all sm:p-3.5 ${
                        selected
                          ? 'surface-card-accent'
                          : 'surface-card hover:border-emerald-500/40'
                      }`}
                    >
                      <p className={`break-words text-sm font-semibold ${selected ? 'text-[#34D399]' : 'text-white'}`}>
                        {p.name}
                      </p>
                      <p className="mt-0.5 break-words text-xs text-[#94A3B8]">{p.tagline}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="surface-card-accent min-w-0 rounded-2xl p-4 sm:p-6 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-400/15 pb-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <img src="/icon.svg" alt="Bot Preview" className="h-8 w-8 shrink-0 rounded-lg" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">{activePersona.name}</p>
                    <p className="text-[11px] text-[#34D399]">Live Chat &amp; Markdown Preview</p>
                  </div>
                </div>
                <span className="shrink-0 font-mono text-[11px] text-[#94A3B8]">Auto-Reply On</span>
              </div>

              <div className="mt-4 space-y-3.5 text-xs sm:mt-5 sm:text-sm">
                <div className="flex justify-end">
                  <div className="min-w-0 max-w-full rounded-2xl rounded-tr-sm border border-slate-400/15 bg-[#161D28] px-3.5 py-2.5 text-[#F1F5F9] sm:max-w-md sm:px-4 sm:py-3">
                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[#94A3B8]">
                      Customer
                    </p>
                    <p className="break-words">{activePersona.userSample}</p>
                  </div>
                </div>
                <div className="flex justify-start">
                  <div className="min-w-0 max-w-full rounded-2xl rounded-tl-sm border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-[#F1F5F9] sm:max-w-lg sm:px-4 sm:py-3">
                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-[#34D399]">
                      Ultimate Bot
                    </p>
                    <MarkdownRenderer content={activePersona.botSample} className="break-words text-xs sm:text-[13px]" />
                  </div>
                </div>
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-400/15 pt-3.5">
                <span className="text-xs text-[#94A3B8]">
                  Customers can also send <span className="font-mono text-[#E2E8F0]">!help</span> anytime.
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate(isAuthenticated ? (isAdmin ? 'admin' : 'dashboard') : 'register')}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#34D399] hover:underline"
                >
                  Customize this persona <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Dynamic Pricing */}
        <section id="plans" className="border-b border-slate-400/15 py-10 sm:py-14">
          <h2 className="font-display text-xl font-semibold text-white sm:text-2xl">Flexible Plans — Free Plan Included</h2>
          <p className="mt-1.5 text-sm text-[#94A3B8] sm:text-base">
            Every new account gets the Free Starter plan automatically on signup. Upgrade anytime — pay via M-Pesa and get reconnected instantly.
          </p>
          <div className="mt-6 grid gap-4 sm:mt-8 sm:grid-cols-2 sm:gap-5 lg:grid-cols-4">
            {plans.map((plan) => {
              const isFree = plan.priceKes <= 0;
              const featured = plan.name.toLowerCase().includes('pro');
              return (
                <div
                  key={plan.id}
                  className={`flex min-w-0 flex-col justify-between rounded-2xl p-4 sm:p-6 ${
                    featured || isFree ? 'surface-card-accent' : 'surface-card'
                  }`}
                >
                  <div>
                    <p className="text-xs text-[#94A3B8] sm:text-sm">{plan.description}</p>
                    <h3 className="mt-1.5 font-display text-lg font-semibold text-white sm:text-xl">{plan.name}</h3>
                    <p className="mt-3 font-mono text-2xl font-semibold tabular-nums text-[#34D399]">
                      {isFree ? 'FREE' : `KES ${plan.priceKes.toLocaleString()}`}{' '}
                      <span className="text-xs font-normal text-[#94A3B8]">/ {plan.durationDays} days</span>
                    </p>
                    <ul className="mt-4 space-y-2 border-t border-slate-400/15 pt-4 text-xs text-[#CBD5E1] sm:text-sm">
                      <li className="flex items-center gap-2">
                        <Check className="h-4 w-4 shrink-0 text-[#34D399]" />{' '}
                        {plan.monthlyMessageLimit.toLocaleString()} AI replies / month
                      </li>
                      <li className="flex items-center gap-2">
                        <Check className="h-4 w-4 shrink-0 text-[#34D399]" /> Always-online 24/7 WhatsApp bot
                      </li>
                      <li className="flex items-center gap-2">
                        <Check className="h-4 w-4 shrink-0 text-[#34D399]" />{' '}
                        {isFree ? 'Included automatically on signup' : 'Pay via M-Pesa — get reconnected instantly'}
                      </li>
                    </ul>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate(isAuthenticated ? (isAdmin ? 'admin' : 'dashboard') : 'register')}
                    className={`mt-5 min-h-[44px] w-full rounded-xl py-2.5 text-sm font-semibold transition-colors ${
                      featured || isFree
                        ? 'neon-glow-btn bg-[#10B981] text-[#04120B] hover:bg-[#34D399]'
                        : 'border border-emerald-500/35 bg-[#0D121A] text-[#34D399] hover:bg-[#10B981] hover:text-[#04120B]'
                    }`}
                  >
                    {isAuthenticated
                      ? isFree
                        ? 'Active in Billing'
                        : 'Upgrade in Billing'
                      : isFree
                        ? 'Start Free on Signup'
                        : 'Get Started Free'}
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* User Help Guide */}
        <section id="help" className="py-10 sm:py-14">
          <div className="surface-card rounded-2xl p-4 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-400/15 pb-3.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#34D399]">
                <HelpCircle className="h-4 w-4" /> Step-by-Step User Guide
              </div>
              <a
                href={WHATSAPP_SUPPORT_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#34D399] hover:underline"
              >
                <MessageCircle className="h-3.5 w-3.5" /> Chat With Support (+254 746 100 508)
              </a>
            </div>
            <div className="mt-4 grid gap-5 text-xs leading-relaxed text-[#94A3B8] md:grid-cols-3">
              <div>
                <p className="font-semibold text-white">How do I create an account?</p>
                <p className="mt-1.5">
                  Tap <strong className="text-[#E2E8F0]">Get Started</strong>, enter your mobile number (e.g.{' '}
                  <span className="font-mono text-[#E2E8F0]">0712345678</span> or{' '}
                  <span className="font-mono text-[#E2E8F0]">254712345678</span>), choose a password, and open your bot
                  dashboard right away.
                </p>
              </div>
              <div>
                <p className="font-semibold text-white">How do I connect WhatsApp?</p>
                <p className="mt-1.5">
                  In the <strong className="text-[#E2E8F0]">WhatsApp</strong> tab, enter your WhatsApp number to
                  receive an 8-character pairing code, then open WhatsApp → Linked Devices → Link with phone number
                  instead.
                </p>
              </div>
              <div>
                <p className="font-semibold text-white">How do I train my bot?</p>
                <p className="mt-1.5">
                  Open <strong className="text-[#E2E8F0]">Studio</strong> to tell your bot its personality, customize 20
                  behavior cards, and add quick FAQ memory cards in <strong className="text-[#E2E8F0]">Cards</strong>.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Rich Footer */}
      <footer className="sticky-chrome relative z-10 border-x-0 border-b-0">
        <div className="mx-auto grid max-w-6xl gap-7 px-4 py-9 sm:px-6 sm:py-12 md:grid-cols-12">
          <div className="min-w-0 space-y-3 md:col-span-5">
            <div className="flex items-center gap-2.5">
              <img src="/icon.svg" alt="Ultimate Bot" className="h-8 w-8 rounded-lg" />
              <span className="font-display text-base font-semibold text-white">Ultimate Bot</span>
            </div>
            <p className="max-w-sm text-xs leading-relaxed text-[#94A3B8]">
              Smart WhatsApp automation built for businesses, creators, and teams. Instant phone pairing, 20
              personality cards, conversational prompting, and effortless M-Pesa billing.
            </p>
            <a
              href={WHATSAPP_SUPPORT_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[38px] items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs font-semibold text-[#34D399] transition-colors hover:bg-[#10B981] hover:text-[#04120B]"
            >
              <MessageCircle className="h-3.5 w-3.5 shrink-0" /> WhatsApp Help: +254 746 100 508
            </a>
          </div>

          <div className="min-w-0 space-y-2.5 text-xs md:col-span-3">
            <p className="font-semibold text-white">Explore</p>
            <ul className="space-y-2 text-[#94A3B8]">
              <li>
                <a href="#how-to-start" className="hover:text-[#34D399]">
                  How to Start
                </a>
              </li>
              <li>
                <a href="#skills" className="hover:text-[#34D399]">
                  Bot Skills (!search &amp; !dl)
                </a>
              </li>
              <li>
                <a href="#training" className="hover:text-[#34D399]">
                  Cards &amp; Prompting
                </a>
              </li>
              <li>
                <a href="#plans" className="hover:text-[#34D399]">
                  M-Pesa Pricing
                </a>
              </li>
            </ul>
          </div>

          <div className="min-w-0 space-y-2.5 text-xs md:col-span-4">
            <p className="font-semibold text-white">Quick Account Actions</p>
            <div className="flex flex-wrap gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => onNavigate(isAuthenticated ? (isAdmin ? 'admin' : 'dashboard') : 'register')}
                className="min-h-[38px] rounded-lg bg-[#10B981] px-3.5 py-2 text-xs font-semibold text-[#04120B] hover:bg-[#34D399]"
              >
                {isAuthenticated ? 'Open My Workspace' : 'Create Free Account'}
              </button>
              <button
                type="button"
                onClick={() => onNavigate('login')}
                className="min-h-[38px] rounded-lg border border-slate-400/20 px-3.5 py-2 text-xs font-medium text-[#E2E8F0] hover:border-emerald-500/50"
              >
                Sign In
              </button>
              <PWAInstallButton compact />
            </div>
            <p className="pt-2 text-[11px] text-slate-500">
              Need instant onboarding help? Tap the floating Helper AI button at the bottom right anytime.
            </p>
          </div>
        </div>

        <div className="border-t border-slate-400/15">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4 text-xs text-slate-500 sm:px-6">
            <span>© {new Date().getFullYear()} Ultimate Bot · All rights reserved</span>
            <span>Free Plan Included · Always-Online 24/7 Bots · Phone Pairing &amp; QR · Mobile App</span>
          </div>
        </div>
      </footer>

      {/* Mobile Bottom Navigation */}
      <MobileBottomNav
        activeKey={mobileSection}
        onSelect={handleMobileNavSelect}
        items={[
          { key: 'home', label: 'Home', icon: <Home className="h-4 w-4" /> },
          { key: 'skills', label: 'Skills', icon: <Globe className="h-4 w-4" /> },
          { key: 'personas', label: 'Personas', icon: <Sparkles className="h-4 w-4" /> },
          { key: 'plans', label: 'Plans', icon: <CreditCard className="h-4 w-4" /> },
          {
            key: 'start',
            label: isAuthenticated ? 'My Bot' : 'Start',
            icon: <Bot className="h-4 w-4" />,
          },
        ]}
      />
    </div>
  );
}
