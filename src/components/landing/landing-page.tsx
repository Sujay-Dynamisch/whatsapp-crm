// Public Flowza landing page. The structure borrows the reference's calm,
// editorial pacing; all product copy and examples describe Flowza itself.

import Image from 'next/image';
import Link from 'next/link';
import type { ComponentType, ReactNode } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  BadgeCheck,
  Bot,
  Check,
  ChevronRight,
  CircleHelp,
  Gauge,
  GitBranch,
  GraduationCap,
  Inbox,
  Languages,
  MessageCircle,
  MessageSquareWarning,
  PhoneCall,
  Radio,
  Rocket,
  Route,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Stethoscope,
  Store,
  UtensilsCrossed,
  Webhook,
  Workflow,
  Wrench,
} from 'lucide-react';

import { CompareTable } from './compare-table';
import { MobileMenu } from './mobile-menu';
import { PlanActions } from './plan-actions';
import { Reveal, SpotlightGrid } from './reveal';
import { LandingCursor } from './landing-cursor';
import {
  CONTACT,
  FAQS,
  FEATURES,
  INDUSTRIES,
  MARKETING_MESSAGE_PRICE,
  PLANS,
  demoLink,
} from './content';

const NAV = [
  { href: '#product', label: 'Product' },
  { href: '#workflows', label: 'Workflows' },
  { href: '#pricing', label: 'Pricing' },
  { href: '#faq', label: 'FAQ' },
];

const ICONS: Record<string, ComponentType<{ className?: string }>> = {
  Inbox,
  Route,
  Radio,
  Gauge,
  Bot,
  Workflow,
  PhoneCall,
  MessageSquareWarning,
  ShieldCheck,
  Languages,
  GitBranch,
  Webhook,
  Store,
  Stethoscope,
  UtensilsCrossed,
  GraduationCap,
  Wrench,
  ShoppingBag,
  Rocket,
};

function SectionIntro({
  kicker,
  title,
  body,
  light = false,
}: {
  kicker: string;
  title: ReactNode;
  body?: string;
  light?: boolean;
}) {
  return (
    <Reveal className="mx-auto mb-12 max-w-6xl px-1 text-left sm:mb-16">
      <p className="mb-4 inline-flex items-center gap-2 text-[11px] font-semibold tracking-[0.16em] text-[#b96840] uppercase">
        <span className="h-1.5 w-1.5 rounded-full bg-[#d27a4b]" />
        {kicker}
      </p>
      <h2 className={`max-w-4xl font-serif text-[2.35rem] leading-[1.02] font-normal tracking-[-0.045em] sm:text-5xl lg:text-[3.65rem] ${light ? 'text-white' : 'text-[#4e3a2a]'}`}>
        {title}
      </h2>
      {body && <p className={`mt-5 max-w-2xl text-base leading-relaxed sm:text-lg ${light ? 'text-white/65' : 'text-[#7d6b5b]'}`}>{body}</p>}
    </Reveal>
  );
}

function FlowzaMark({ className = 'h-8 w-8' }: { className?: string }) {
  return <Image src="/brand/flowza-circle-192.png" alt="" width={32} height={32} className={`${className} rounded-full`} />;
}

function HeroWorkspace() {
  return (
    <div className="lp-workspace-stage relative mx-auto mt-14 w-full max-w-[1120px] sm:mt-20">
      <svg className="lp-ribbon pointer-events-none absolute inset-0 z-0 h-full w-full" viewBox="0 0 1120 500" fill="none" aria-hidden="true">
        <path d="M20 290C180 90 286 445 454 255S710 65 836 238s200 210 264-55" stroke="url(#lp-ribbon-gradient)" strokeWidth="2" strokeDasharray="7 11" />
        <defs>
          <linearGradient id="lp-ribbon-gradient" x1="20" y1="250" x2="1100" y2="250" gradientUnits="userSpaceOnUse">
            <stop stopColor="#91d7b1" />
            <stop offset=".52" stopColor="#9f98f4" />
            <stop offset="1" stopColor="#e6b879" />
          </linearGradient>
        </defs>
      </svg>

      <div className="lp-float-slow absolute top-1 left-2 z-20 hidden items-center gap-2 rounded-full border border-[#e7ece7] bg-white px-3 py-2 text-xs font-medium text-[#26352c] shadow-[0_8px_30px_rgba(30,50,37,.1)] sm:flex md:-left-2">
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-100 text-emerald-800"><Inbox className="h-3.5 w-3.5" /></span>
        Shared team inbox
      </div>
      <div className="lp-float-late absolute right-1 bottom-1 z-20 hidden items-center gap-2 rounded-full border border-[#ece8f7] bg-white px-3 py-2 text-xs font-medium text-[#26352c] shadow-[0_8px_30px_rgba(30,50,37,.1)] sm:flex md:-right-2">
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-violet-100 text-violet-700"><Route className="h-3.5 w-3.5" /></span>
        Journeys keep moving
      </div>

      <div className="relative z-10 mx-auto grid max-w-[920px] overflow-hidden rounded-[1.6rem] border border-[#e5eae5] bg-white text-left shadow-[0_28px_90px_rgba(24,42,31,.13)] sm:grid-cols-[180px_minmax(0,1fr)] lg:grid-cols-[190px_minmax(0,1fr)_230px]">
        <aside className="hidden border-r border-[#edf0ed] bg-[#fafbf9] p-4 sm:block">
          <div className="mb-7 flex items-center gap-2 px-1">
            <FlowzaMark className="h-6 w-6" />
            <span className="text-sm font-semibold tracking-tight text-[#18261e]">Flowza</span>
          </div>
          <div className="space-y-1 text-[11px]">
            <div className="flex items-center gap-2 rounded-lg bg-emerald-50 px-2.5 py-2 font-semibold text-emerald-800"><Inbox className="h-3.5 w-3.5" /> Inbox <span className="ml-auto rounded-full bg-emerald-200/70 px-1.5 py-0.5 text-[9px]">12</span></div>
            <div className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[#78847c]"><Route className="h-3.5 w-3.5" /> Journeys</div>
            <div className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[#78847c]"><PhoneCall className="h-3.5 w-3.5" /> Callbacks</div>
            <div className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[#78847c]"><GitBranch className="h-3.5 w-3.5" /> Pipelines</div>
          </div>
          <div className="mt-9 border-t border-[#edf0ed] pt-4">
            <p className="px-2 text-[9px] font-semibold tracking-[.12em] text-[#9aa49d] uppercase">Your team</p>
            <div className="mt-3 flex items-center gap-2 px-2">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#e7e7fb] text-[9px] font-semibold text-violet-800">AS</span>
              <span className="text-[10px] text-[#526057]">Asha · online</span>
              <span className="ml-auto h-1.5 w-1.5 rounded-full bg-emerald-500" />
            </div>
          </div>
        </aside>

        <div className="min-w-0">
          <div className="flex h-12 items-center justify-between border-b border-[#edf0ed] px-4 sm:px-5">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#24342a]"><span className="sm:hidden"><FlowzaMark className="h-5 w-5" /></span>Inbox <span className="font-normal text-[#9aa49d]">/</span> All conversations</div>
            <div className="flex items-center gap-1.5">
              <span className="hidden rounded-full bg-emerald-50 px-2 py-1 text-[9px] font-medium text-emerald-800 sm:inline">3 teammates online</span>
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#e5edf8] text-[9px] font-semibold text-[#426282]">SK</span>
            </div>
          </div>
          <div className="grid min-h-[315px] sm:grid-cols-[155px_minmax(0,1fr)] lg:min-h-[350px] lg:grid-cols-[165px_minmax(0,1fr)]">
            <div className="hidden border-r border-[#edf0ed] bg-[#fdfefd] sm:block">
              <div className="border-b border-[#edf0ed] px-3 py-3 text-[10px] font-semibold text-[#445148]">Recent <span className="ml-1 text-[#a1aaa3]">⌄</span></div>
              <div className="border-l-2 border-emerald-500 bg-emerald-50/80 px-3 py-3">
                <div className="flex items-center gap-2"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#f5ddcf] text-[9px] font-semibold text-[#744832]">AP</span><span className="text-[10px] font-semibold text-[#29362d]">Asha Patil</span><span className="ml-auto text-[8px] text-[#9aa49d]">now</span></div>
                <p className="mt-1.5 truncate pl-9 text-[9px] text-[#748077]">Can you share the details?</p>
              </div>
              <div className="px-3 py-3"><div className="flex items-center gap-2"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#dce9f4] text-[9px] font-semibold text-[#426282]">RK</span><span className="text-[10px] font-medium text-[#526057]">Ravi Kumar</span></div><p className="mt-1.5 truncate pl-9 text-[9px] text-[#97a099]">Thanks, got it.</p></div>
              <div className="px-3 py-3"><div className="flex items-center gap-2"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#e7e4f6] text-[9px] font-semibold text-violet-700">NM</span><span className="text-[10px] font-medium text-[#526057]">Nidhi M.</span></div><p className="mt-1.5 truncate pl-9 text-[9px] text-[#97a099]">I am interested.</p></div>
            </div>
            <div className="flex min-w-0 flex-col bg-[radial-gradient(#dce7df_0.7px,transparent_.7px)] [background-size:15px_15px]">
              <div className="flex items-center gap-2 border-b border-[#edf0ed] bg-white/90 px-3 py-2.5 sm:px-4">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#f5ddcf] text-[9px] font-semibold text-[#744832]">AP</span>
                <div><p className="text-[10px] font-semibold text-[#29362d]">Asha Patil</p><p className="text-[8px] text-emerald-700">Active conversation</p></div>
                <span className="ml-auto rounded-md border border-[#e7ece7] bg-white px-2 py-1 text-[8px] text-[#768178]">Assigned to you</span>
              </div>
              <div className="flex flex-1 flex-col justify-end gap-2 p-3 sm:p-4">
                <div className="max-w-[78%] self-start rounded-2xl rounded-bl-sm border border-[#e8ece8] bg-white px-3 py-2 text-[10px] leading-relaxed text-[#435047] shadow-sm">Hi, I want to know how the program works. <span className="ml-1 text-[8px] text-[#9aa49d]">10:42</span></div>
                <div className="max-w-[84%] self-end rounded-2xl rounded-br-sm bg-[#dcf4e6] px-3 py-2 text-[10px] leading-relaxed text-[#244b35]">Happy to help. I can share the details or have our team call you. <span className="ml-1 text-[8px] text-[#679174]">10:43 ✓✓</span></div>
                <div className="max-w-[78%] self-start rounded-2xl rounded-bl-sm border border-[#e8ece8] bg-white px-3 py-2 text-[10px] leading-relaxed text-[#435047] shadow-sm">Could you have someone call me? <span className="ml-1 text-[8px] text-[#9aa49d]">10:44</span></div>
                <div className="mt-1 flex items-center gap-2 rounded-xl border border-[#e5eae5] bg-white px-3 py-2 text-[9px] text-[#a0aaa2] shadow-sm"><span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">+</span> Reply to Asha… <span className="ml-auto">◉　➤</span></div>
              </div>
            </div>
          </div>
        </div>

        <aside className="hidden border-l border-[#edf0ed] bg-[#fcfdfb] p-4 lg:block">
          <div className="rounded-xl border border-[#e8ece8] bg-white p-3 shadow-[0_4px_16px_rgba(30,50,37,.04)]">
            <div className="flex items-center justify-between"><p className="text-[10px] font-semibold text-[#35443a]">Journey status</p><span className="rounded-full bg-emerald-50 px-1.5 py-0.5 text-[8px] font-medium text-emerald-800">Active</span></div>
            <div className="mt-3 space-y-2.5">
              <JourneyStep label="Registration confirmed" state="done" />
              <JourneyStep label="Webinar check-in" state="done" />
              <JourneyStep label="Callback requested" state="current" />
              <JourneyStep label="Follow-up" state="next" />
            </div>
          </div>
          <div className="mt-3 rounded-xl bg-[#f3f5f2] p-3">
            <p className="text-[9px] font-medium text-[#69756c]">Lead owner</p>
            <p className="mt-1 text-[10px] font-semibold text-[#35443a]">Sujal Khedekar</p>
            <p className="mt-1 text-[9px] text-[#8b968d]">Next call · Today, 4:30 PM</p>
          </div>
        </aside>
      </div>

      <div className="lp-float-slow absolute -right-1 top-[15%] z-20 hidden rounded-xl border border-[#e6e8f3] bg-white px-3 py-2 shadow-[0_10px_35px_rgba(30,50,37,.1)] sm:block md:-right-4">
        <div className="flex items-center gap-2"><span className="flex h-7 w-7 items-center justify-center rounded-lg bg-violet-50 text-violet-700"><Sparkles className="h-3.5 w-3.5" /></span><div><p className="text-[9px] font-semibold text-[#39443b]">AI reply draft</p><p className="text-[8px] text-[#8b968d]">Ready for your review</p></div></div>
      </div>
    </div>
  );
}

function JourneyStep({ label, state }: { label: string; state: 'done' | 'current' | 'next' }) {
  return (
    <div className="flex items-center gap-2">
      <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${state === 'done' ? 'bg-emerald-500 text-white' : state === 'current' ? 'border border-emerald-500 bg-emerald-50 text-emerald-700' : 'border border-[#dce2dc] text-transparent'}`}>
        {state === 'done' ? <Check className="h-2.5 w-2.5" strokeWidth={3} /> : state === 'current' ? <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> : null}
      </span>
      <span className={`text-[8px] ${state === 'current' ? 'font-semibold text-[#35443a]' : 'text-[#89938b]'}`}>{label}</span>
      {state === 'current' && <span className="ml-auto text-[7px] text-emerald-700">Now</span>}
    </div>
  );
}

function ProductCard({
  icon: Icon,
  kicker,
  title,
  body,
  children,
  tone,
}: {
  icon: ComponentType<{ className?: string }>;
  kicker: string;
  title: string;
  body: string;
  children: ReactNode;
  tone: 'green' | 'violet' | 'amber';
}) {
  const toneClass = {
    green: 'bg-emerald-100 text-emerald-800',
    violet: 'bg-violet-100 text-violet-800',
    amber: 'bg-amber-100 text-amber-800',
  }[tone];
  return (
    <article className="lp-product-card group relative h-full overflow-hidden border-t border-[#d9cbbd] bg-transparent px-1 pt-5 pb-3 sm:px-2 sm:pt-7">
      <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[#f0e5d9] text-[#795238] transition-transform duration-300 group-hover:-rotate-3 group-hover:scale-105"><Icon className="h-5 w-5" /></div>
      <p className="mt-5 text-[10px] font-semibold tracking-[.14em] text-[#b96840] uppercase">{kicker}</p>
      <h3 className="mt-2 max-w-sm font-serif text-[1.65rem] leading-[1.08] font-normal tracking-[-.025em] text-[#4e3a2a]">{title}</h3>
      <p className="mt-3 min-h-[3.5rem] text-sm leading-relaxed text-[#7d6b5b]">{body}</p>
      <div className={`mt-6 min-h-[170px] overflow-hidden rounded-xl p-4 ${toneClass}`}>{children}</div>
    </article>
  );
}

export function LandingPage() {
  return (
    <main className="lp min-h-screen overflow-x-hidden bg-white text-[#4e3a2a] antialiased selection:bg-[#f4d7c7] selection:text-[#4e3a2a]">
      <header className="fixed inset-x-0 top-0 z-50 border-b border-[#eee6de]/85 bg-white/90 backdrop-blur-xl">
        <nav className="mx-auto flex h-[72px] max-w-7xl items-center gap-5 px-4 sm:px-6 lg:px-8" aria-label="Main navigation">
          <Link href="/" className="flex shrink-0 items-center gap-2.5" aria-label="Flowza home">
            <FlowzaMark />
            <span className="text-[19px] font-semibold tracking-[-.05em] text-[#4e3a2a]">Flowza</span>
          </Link>
          <div className="hidden items-center gap-7 pl-7 text-[13px] font-medium text-[#796b5f] md:flex">
            {NAV.map((item) => <a key={item.href} href={item.href} className="transition-colors hover:text-[#17231b]">{item.label}</a>)}
          </div>
          <div className="ml-auto flex items-center gap-2 sm:gap-4">
            <Link href="/login" className="hidden px-2 py-2 text-sm font-medium text-[#6f5a49] transition-colors hover:text-[#35271d] min-[420px]:block">Sign in</Link>
            <a href={demoLink()} target="_blank" rel="noopener noreferrer" className="group inline-flex items-center gap-2 rounded-full bg-[#4e3a2a] px-4 py-2.5 text-xs font-semibold text-white transition-all hover:-translate-y-0.5 hover:bg-[#674b36] sm:px-5 sm:text-sm">
              Book a demo <ArrowUpRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
            </a>
            <MobileMenu links={NAV} demoHref={demoLink()} />
          </div>
        </nav>
      </header>

      <section className="lp-hero relative px-4 pt-32 pb-14 sm:px-6 sm:pt-40 sm:pb-20 lg:px-8">
        <div className="lp-hero-wash pointer-events-none absolute inset-x-0 top-0 -z-10 h-[730px]" />
        <div className="mx-auto max-w-6xl text-center lg:text-left">
          <Reveal>
            <a href="#product" className="inline-flex items-center gap-2 rounded-full border border-[#eaded2] bg-[#fffdfa] px-3.5 py-1.5 text-[11px] font-medium text-[#745f4d] shadow-[0_3px_12px_rgba(78,58,42,.04)] transition-colors hover:border-[#d59a76] sm:text-xs">
              <span className="h-1.5 w-1.5 rounded-full bg-[#d27a4b]" />
              WhatsApp CRM for teams that care about every lead
              <ChevronRight className="h-3 w-3 text-emerald-700" />
            </a>
          </Reveal>
          <Reveal delay={80}>
            <h1 className="mx-auto mt-7 max-w-[17ch] font-sans text-[clamp(2.5rem,6.6vw,5.4rem)] leading-[.98] font-semibold tracking-[-.07em] text-[#33261d] lg:mx-0">
              Every conversation can move your business <span className="lp-highlight relative text-[#875033]">forward.</span>
            </h1>
          </Reveal>
          <Reveal delay={150}>
            <p className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-[#7d6b5b] sm:mt-7 sm:text-lg lg:mx-0">
              Keep your team in sync, follow up at the right moment, and make sure no customer gets lost between hello and done.
            </p>
          </Reveal>
          <Reveal delay={220}>
            <div className="mt-8 flex flex-col items-center justify-center gap-3 min-[420px]:flex-row lg:justify-start">
              <a href={demoLink()} target="_blank" rel="noopener noreferrer" className="group inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-[#4e3a2a] px-6 py-3.5 text-sm font-semibold text-white shadow-[0_12px_30px_rgba(78,58,42,.16)] transition-all hover:-translate-y-0.5 hover:bg-[#674b36] min-[420px]:w-auto">
                <MessageCircle className="h-4 w-4 text-[#f4b38c]" /> Get a free live demo <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
              </a>
              <a href="#product" className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full border border-[#e8ded4] bg-white/85 px-6 py-3.5 text-sm font-semibold text-[#614b38] transition-colors hover:border-[#d5b8a2] hover:bg-[#fffdfa] min-[420px]:w-auto">
                Explore Flowza <ArrowDown className="h-3.5 w-3.5" />
              </a>
            </div>
          </Reveal>
          <Reveal delay={290}>
            <p className="mx-auto mt-5 max-w-xl text-[11px] font-medium leading-relaxed text-[#928276] lg:mx-0">Official WhatsApp Business API <span className="mx-1.5 text-[#c3b4a7]">·</span> Built for Indian businesses <span className="mx-1.5 text-[#c3b4a7]">·</span> Plans from ₹999/month</p>
          </Reveal>
        </div>

        <Reveal delay={320} className="mx-auto max-w-6xl">
          <HeroWorkspace />
        </Reveal>
      </section>

      <section className="border-y border-[#eee6de] bg-[#fbf9f5] py-5" aria-label="Flowza capabilities">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-8 gap-y-3 px-5 text-[11px] font-medium text-[#796b5f] sm:gap-x-12 sm:text-xs">
          <span className="inline-flex items-center gap-2"><Inbox className="h-4 w-4 text-[#b96840]" /> Shared inbox</span>
          <span className="inline-flex items-center gap-2"><Route className="h-4 w-4 text-[#b96840]" /> Customer journeys</span>
          <span className="inline-flex items-center gap-2"><PhoneCall className="h-4 w-4 text-[#b96840]" /> Callback desk</span>
          <span className="inline-flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-[#b96840]" /> Team permissions</span>
        </div>
      </section>

      <section id="product" className="scroll-mt-24 px-4 py-20 sm:px-6 sm:py-28 lg:px-8">
        <SectionIntro
          kicker="One workspace for the whole conversation"
          title={<>One inbox for people.<br className="hidden sm:block" /> One Flowza for the follow-through.</>}
          body="Your team sees the full context. Automation handles the next step. And you stay in control of what goes out."
        />
        <SpotlightGrid className="mx-auto grid max-w-6xl gap-x-7 gap-y-10 md:grid-cols-3">
          <Reveal delay={0}>
            <ProductCard icon={Inbox} kicker="01 · Shared inbox" title="A clear view of every conversation" body="Assign chats, stay aware of who is online, and give every customer a thoughtful reply from one shared place." tone="green">
              <div className="space-y-2.5">
                <div className="flex items-center gap-2 rounded-lg bg-white/85 p-2 text-[9px] text-[#3f5145]"><span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#f5ddcf] text-[8px] font-semibold">AP</span><span className="font-semibold">Asha Patil</span><span className="ml-auto text-[#849087]">now</span></div>
                <div className="ml-auto max-w-[82%] rounded-xl rounded-br-sm bg-emerald-700 px-2.5 py-2 text-[9px] leading-relaxed text-white">I can help with that. Would you like a call?</div>
                <div className="flex items-center gap-2 rounded-lg bg-white/65 px-2.5 py-2 text-[8px] text-[#829086]">Reply to Asha… <span className="ml-auto text-emerald-800">Send ↗</span></div>
              </div>
            </ProductCard>
          </Reveal>
          <Reveal delay={90}>
            <ProductCard icon={Route} kicker="02 · Journeys" title="Follow-ups that respect the moment" body="Build visual journeys with reminders, branching, wait steps and clear outcomes, all from the same customer record." tone="violet">
              <div className="flex h-full min-h-[138px] flex-col justify-center gap-2.5">
                {[['Contact registered', 'done'], ['Webinar reminder', 'done'], ['Check-in reply', 'active'], ['Next best action', 'next']].map(([label, status], i) => (
                  <div key={label} className="flex items-center gap-2.5">
                    <span className={`flex h-5 w-5 items-center justify-center rounded-full text-[8px] ${status === 'done' ? 'bg-emerald-600 text-white' : status === 'active' ? 'border border-violet-500 bg-white text-violet-700' : 'border border-[#c9cedf] text-[#a0a5b4]'}`}>{status === 'done' ? <Check className="h-3 w-3" strokeWidth={3} /> : i + 1}</span>
                    <span className={`text-[9px] ${status === 'active' ? 'font-semibold text-[#46415f]' : 'text-[#77738a]'}`}>{label}</span>
                    {status === 'active' && <span className="ml-auto rounded-full bg-white px-2 py-0.5 text-[7px] font-semibold text-violet-800">Waiting</span>}
                  </div>
                ))}
              </div>
            </ProductCard>
          </Reveal>
          <Reveal delay={180}>
            <ProductCard icon={MessageSquareWarning} kicker="03 · Recovery" title="When a message misses, recover it" body="Understand why Meta refused a send, then retry, reschedule, or use a safe in-window fallback." tone="amber">
              <div className="rounded-lg border border-white/80 bg-white/85 p-3">
                <div className="flex items-center justify-between"><span className="text-[9px] font-semibold text-[#5b4a2b]">Follow-up could not send</span><span className="rounded-full bg-rose-100 px-1.5 py-0.5 text-[7px] font-semibold text-rose-800">Review</span></div>
                <p className="mt-2 text-[8px] leading-relaxed text-[#776a51]">Choose a safe retry time or send as text when the customer window is open.</p>
                <div className="mt-3 flex gap-1.5"><span className="rounded-md bg-[#f3f4ef] px-2 py-1 text-[7px] font-medium text-[#657168]">Schedule</span><span className="rounded-md bg-emerald-700 px-2 py-1 text-[7px] font-semibold text-white">Send as text</span></div>
              </div>
            </ProductCard>
          </Reveal>
        </SpotlightGrid>
      </section>

      <section id="workflows" className="relative overflow-hidden border-y border-[#f0e8df] bg-[#fbf9f5] px-4 py-20 text-[#4e3a2a] sm:px-6 sm:py-28 lg:px-8">
        <div className="lp-night-glow pointer-events-none absolute inset-0" />
        <div className="relative mx-auto max-w-6xl">
          <SectionIntro kicker="The work keeps moving" title={<>A better handoff<br className="hidden sm:block" /> at every stage.</>} body="From the first inquiry to a booked call or a completed payment, your team sees what happened and what comes next." />
          <Reveal>
            <div className="relative overflow-hidden rounded-[1.2rem] border border-[#e9dfd4] bg-white p-4 text-[#4e3a2a] shadow-[0_24px_70px_rgba(78,58,42,.09)] sm:p-7">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e7ece6] pb-4">
                <div><p className="text-[10px] font-semibold tracking-[.14em] text-emerald-800 uppercase">A customer journey</p><h3 className="mt-1 text-lg font-semibold tracking-[-.03em]">Webinar lead follow-up</h3></div>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1.5 text-[9px] font-semibold text-emerald-900"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-600" /> Running</span>
              </div>
              <div className="relative grid gap-3 py-5 sm:grid-cols-2 lg:grid-cols-5">
                <div className="lp-flow-line absolute top-[50%] right-[8%] left-[8%] hidden h-px bg-[#dce8de] lg:block" />
                {[
                  { n: '01', title: 'New registration', body: 'Contact added', icon: Inbox },
                  { n: '02', title: 'Confirm session', body: 'Template sent', icon: BadgeCheck },
                  { n: '03', title: 'Send reminder', body: 'At the right time', icon: Radio },
                  { n: '04', title: 'Check in', body: 'Wait for a reply', icon: MessageCircle },
                  { n: '05', title: 'Next step', body: 'Join · callback · FAQ', icon: ArrowRight },
                ].map((step, i) => {
                  const Icon = step.icon;
                  return <div key={step.n} className={`lp-step relative z-10 rounded-xl border bg-white px-3 py-4 transition-all duration-300 hover:-translate-y-1 hover:shadow-md ${i === 3 ? 'border-emerald-300 shadow-[0_8px_28px_rgba(39,139,73,.09)]' : 'border-[#e6ebe5]'}`}>
                    <div className="flex items-center justify-between"><span className="text-[8px] font-semibold tracking-[.12em] text-[#9ca79e]">STEP {step.n}</span><span className={`flex h-7 w-7 items-center justify-center rounded-lg ${i === 3 ? 'bg-emerald-100 text-emerald-800' : 'bg-[#f1f4f0] text-[#68786b]'}`}><Icon className="h-3.5 w-3.5" /></span></div>
                    <p className="mt-5 text-[11px] font-semibold text-[#314036]">{step.title}</p><p className="mt-1 text-[9px] text-[#879188]">{step.body}</p>
                  </div>;
                })}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#e7ece6] pt-4 text-[9px] text-[#7f8b81]"><span className="inline-flex items-center gap-1.5"><ShieldCheck className="h-3.5 w-3.5 text-emerald-700" /> Stop rules protect opted-out and paid customers</span><span className="font-medium text-[#526157]">Every step is visible to your team</span></div>
            </div>
          </Reveal>
          <div className="mt-8 grid gap-4 sm:grid-cols-3">
            {[
              ['Your team stays in charge', 'Approval, access and role controls keep sensitive actions with the right people.'],
              ['Every reply has context', 'Customer history, notes and journey status stay together in the conversation.'],
              ['Automation stays accountable', 'Delivery states and failed sends are visible, with a path to recover.'],
            ].map(([title, body], i) => <Reveal key={title} delay={i * 80}><div className="h-full border-t border-[#ddcfc2] pt-4"><h3 className="font-serif text-xl text-[#4e3a2a]">{title}</h3><p className="mt-2 text-sm leading-relaxed text-[#7d6b5b]">{body}</p></div></Reveal>)}
          </div>
        </div>
      </section>

      <section className="px-4 py-20 sm:px-6 sm:py-28 lg:px-8">
        <SectionIntro kicker="Built around real conversations" title="Small details. A much calmer day." body="The everyday work is easier when the important details do not get lost between tools and teammates." />
        <SpotlightGrid className="mx-auto grid max-w-6xl gap-3 sm:grid-cols-2 lg:grid-cols-12">
          {FEATURES.map((feature, index) => {
            const Icon = ICONS[feature.icon] ?? Sparkles;
            const span = index === 0 ? 'lg:col-span-7 sm:col-span-2' : index === 1 ? 'lg:col-span-5' : 'lg:col-span-4';
            return <Reveal key={feature.title} delay={(index % 3) * 60} className={span}><article data-spotlight className="lp-detail-card group relative flex h-full min-h-44 flex-col justify-between overflow-hidden rounded-[1.1rem] border border-[#eee5dc] bg-[#fffdfa] p-5 sm:p-6">
              <div className="relative z-10 flex items-start justify-between gap-4"><span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#f3e7dd] text-[#895b3d] transition-transform group-hover:scale-105"><Icon className="h-5 w-5" /></span>{feature.tag && <span className="rounded-full bg-[#f9ede4] px-2.5 py-1 text-[9px] font-semibold text-[#9b5d38]">{feature.tag}</span>}</div>
              <div className="relative z-10 mt-8"><h3 className="font-serif text-xl leading-tight text-[#4e3a2a]">{feature.title}</h3><p className="mt-2 max-w-lg text-sm leading-relaxed text-[#7d6b5b]">{feature.body}</p></div>
            </article></Reveal>;
          })}
        </SpotlightGrid>
      </section>

      <section className="overflow-hidden border-y border-[#eee6de] bg-[#fbf9f5] py-14 sm:py-16" aria-label="Businesses Flowza supports">
        <div className="mx-auto mb-7 max-w-6xl px-5 text-center"><p className="text-[10px] font-semibold tracking-[.15em] text-[#b96840] uppercase">Made for the way you work</p><h2 className="mt-2 font-serif text-3xl font-normal tracking-[-.03em] text-[#4e3a2a] sm:text-4xl">From local teams to growing businesses</h2></div>
        <div className="lp-marquee-mask">
          <div className="lp-industries flex w-max gap-3.5 px-2">
            {[...INDUSTRIES, ...INDUSTRIES].map((industry, i) => {
              const Icon = ICONS[industry.icon] ?? Store;
              return <div key={`${industry.name}-${i}`} aria-hidden={i >= INDUSTRIES.length} className="w-[220px] shrink-0 rounded-[1.1rem] border border-[#eee5dc] bg-white p-4 shadow-[0_8px_24px_rgba(78,58,42,.045)] sm:w-[245px]">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#f3e7dd] text-[#895b3d]"><Icon className="h-4 w-4" /></span>
                <h3 className="mt-3 font-serif text-lg text-[#4e3a2a]">{industry.name}</h3><p className="mt-1 text-[11px] leading-relaxed text-[#7d6b5b]">{industry.use}</p>
              </div>;
            })}
          </div>
        </div>
      </section>

      <section id="pricing" className="scroll-mt-24 bg-[#fbf9f5] px-4 py-20 sm:px-6 sm:py-28 lg:px-8">
        <SectionIntro kicker="Straightforward plans" title="Choose the room you need to grow." body="Start with your core customer conversations. Add more automation, control and team capacity as you grow." />
        <div className="mx-auto grid max-w-6xl gap-4 md:grid-cols-2 xl:grid-cols-4">
          {PLANS.map((plan, index) => <Reveal key={plan.name} delay={index * 60} className="h-full"><article className={`relative flex h-full flex-col rounded-[1.1rem] border p-5 sm:p-6 ${plan.highlight ? 'lp-plan-featured border-[#4e3a2a] bg-[#4e3a2a] text-white shadow-[0_18px_55px_rgba(78,58,42,.17)]' : 'border-[#e9dfd5] bg-white text-[#4e3a2a]'}`}>
            {plan.badge && <span className="absolute -top-3 left-5 rounded-full bg-[#f0b28c] px-3 py-1 text-[9px] font-semibold text-[#4e3a2a]">{plan.badge}</span>}
            <p className={`font-serif text-xl ${plan.highlight ? 'text-white' : 'text-[#4e3a2a]'}`}>{plan.name}</p>
            <p className={`mt-2 min-h-10 text-[11px] leading-relaxed ${plan.highlight ? 'text-white/70' : 'text-[#7d6b5b]'}`}>{plan.blurb}</p>
            <p className="mt-5 flex items-baseline gap-1"><span className={`font-serif text-4xl tracking-[-.05em] ${plan.highlight ? 'text-white' : 'text-[#4e3a2a]'}`}>{plan.price}</span><span className={`text-xs ${plan.highlight ? 'text-white/60' : 'text-[#928276]'}`}>{plan.period}</span></p>
            <PlanActions plan={plan} />
            {plan.includes && <p className={`mt-5 text-[9px] font-semibold uppercase tracking-[.08em] ${plan.highlight ? 'text-white/55' : 'text-[#8a958c]'}`}>{plan.includes}</p>}
            <ul className={`${plan.includes ? 'mt-3' : 'mt-5'} space-y-2.5`}>
              {plan.features.map((item) => <li key={item} className={`flex items-start gap-2 text-[10px] leading-relaxed ${plan.highlight ? 'text-white/75' : 'text-[#68756b]'}`}><Check className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${plan.highlight ? 'text-emerald-300' : 'text-emerald-700'}`} />{item}</li>)}
            </ul>
          </article></Reveal>)}
        </div>
        <Reveal className="mx-auto mt-5 max-w-6xl">
          <div className="flex items-start gap-3 rounded-2xl border border-[#e4e9e3] bg-white px-4 py-4 sm:items-center sm:px-5"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#f1f4ee] text-[#59725e]"><CircleHelp className="h-4 w-4" /></span><p className="text-[10px] leading-relaxed text-[#768278] sm:text-xs"><strong className="text-[#35453a]">WhatsApp message charges are separate.</strong> Marketing templates are charged by Meta at current rates (currently about {MARKETING_MESSAGE_PRICE} per message in India). Customer-service replies in the open 24-hour window follow Meta’s current pricing rules.</p></div>
        </Reveal>
      </section>

      <section id="compare" className="scroll-mt-24 bg-white px-4 py-20 sm:px-6 sm:py-24 lg:px-8">
        <SectionIntro kicker="Compare your options" title="More room for the work that matters." body="See how Flowza’s everyday workflow tools compare with other WhatsApp platforms." />
        <div className="mx-auto max-w-6xl"><Reveal><CompareTable /></Reveal></div>
      </section>

      <section id="faq" className="scroll-mt-24 px-4 py-20 sm:px-6 sm:py-28 lg:px-8">
        <SectionIntro kicker="Good to know" title="A few things teams ask us." />
        <div className="mx-auto max-w-3xl divide-y divide-[#e5eae5] border-y border-[#e5eae5]">
          {FAQS.map((faq, i) => <Reveal key={faq.q} delay={Math.min(i, 4) * 35}><details className="group py-4 sm:py-5">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-sm font-semibold text-[#2c3a31] [&::-webkit-details-marker]:hidden"><span>{faq.q}</span><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#dfe6df] text-[#5e7162] transition-transform duration-200 group-open:rotate-45">+</span></summary>
            <p className="max-w-2xl pr-10 pt-3 text-xs leading-relaxed text-[#77847a] sm:text-sm">{faq.a}</p>
          </details></Reveal>)}
        </div>
      </section>

      <section id="demo" className="scroll-mt-24 px-4 pb-16 sm:px-6 sm:pb-20 lg:px-8">
        <Reveal className="mx-auto max-w-6xl">
          <div className="lp-cta-panel relative grid overflow-hidden rounded-[1.45rem] border border-[#eaded2] bg-[#fbf6f0] px-5 py-9 shadow-[0_18px_60px_rgba(78,58,42,.07)] sm:px-10 sm:py-12 lg:grid-cols-[1.25fr_.75fr] lg:items-end lg:gap-12 lg:px-14 lg:py-16">
            <div className="pointer-events-none absolute -top-36 right-[-7rem] h-96 w-96 rounded-full border border-[#e9cdbb] opacity-70" />
            <div className="pointer-events-none absolute -top-24 right-[-3rem] h-80 w-80 rounded-full border border-[#efdcd0] opacity-70" />
            <div className="relative">
              <p className="text-[10px] font-semibold tracking-[.15em] text-[#b96840] uppercase">See your workflow in Flowza</p>
              <h2 className="mt-4 max-w-2xl font-serif text-[2.4rem] leading-[1.02] font-normal tracking-[-.045em] text-[#4e3a2a] sm:text-5xl">Make the next customer conversation easier.</h2>
            </div>
            <div className="relative mt-6 lg:mt-0 lg:pb-1">
              <p className="max-w-md text-sm leading-relaxed text-[#7d6b5b]">Bring your real use case. We’ll show you how the inbox, journeys and team tools fit together.</p>
              <a href={demoLink()} target="_blank" rel="noopener noreferrer" className="group mt-6 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-[#4e3a2a] px-5 py-3 text-center text-sm font-semibold text-white shadow-[0_8px_18px_rgba(78,58,42,.16)] transition-all hover:-translate-y-0.5 hover:bg-[#674b36] sm:w-auto">Talk to us on WhatsApp <ArrowRight className="h-4 w-4 shrink-0 transition-transform group-hover:translate-x-1" /></a>
              <p className="mt-3 text-[11px] text-[#8a7869]">Or call <a className="font-medium text-[#674b36] underline decoration-[#c9a78f] underline-offset-2" href={`tel:${CONTACT.phoneDisplay.replace(/[^+\d]/g, '')}`}>{CONTACT.phoneDisplay}</a></p>
            </div>
          </div>
        </Reveal>
      </section>

      <footer className="border-t border-[#eee6de] bg-[#fbf9f5] px-4 py-8 sm:px-6 sm:py-9 lg:px-8">
        <div className="mx-auto grid max-w-6xl gap-5 sm:grid-cols-[1fr_auto] sm:items-center lg:grid-cols-[1fr_auto_auto] lg:gap-10">
          <Link href="/" className="flex min-w-0 items-center gap-2.5">
            <FlowzaMark className="h-8 w-8 shrink-0" />
            <span className="min-w-0"><span className="block text-sm font-semibold tracking-[-.04em] text-[#4e3a2a]">Flowza</span><span className="mt-0.5 block text-[10px] text-[#8a7869]">Customer conversations, in motion.</span></span>
          </Link>
          <nav aria-label="Footer navigation" className="flex flex-wrap gap-x-5 gap-y-2 text-xs font-medium text-[#796b5f] sm:justify-end">
            <a href="#product" className="transition-colors hover:text-[#4e3a2a]">Product</a><a href="#pricing" className="transition-colors hover:text-[#4e3a2a]">Pricing</a><a href="#faq" className="transition-colors hover:text-[#4e3a2a]">FAQ</a><Link href="/login" className="transition-colors hover:text-[#4e3a2a]">Sign in</Link><Link href="/signup" className="transition-colors hover:text-[#4e3a2a]">Sign up</Link>
          </nav>
          <p className="border-t border-[#eee6de] pt-4 text-[10px] text-[#8a7869] sm:col-span-2 sm:text-center lg:col-span-1 lg:border-0 lg:pt-0 lg:text-right">© {new Date().getFullYear()} Flowza</p>
        </div>
      </footer>
      <LandingCursor />
    </main>
  );
}
