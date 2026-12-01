'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, ExternalLink, Pause, Play, Radio, Volume2, VolumeX } from 'lucide-react';
import { informationApi, type InformationDigest } from '@/lib/information-api';
import { Button } from '@/components/ui/primitives';
import { useDeliveryResource } from './delivery-ui';

// Intent: a merchant scans a sourced briefing before commissioning work.
// Hierarchy: one headline, provenance above, next actions below.
// Palette/depth: existing cream paper, ink type, quiet inset surfaces.
// Type/spacing: existing 14px body, 20px headline and 4px rhythm.
export function InformationPlayer({ digest, compact = false }: { digest: InformationDigest; compact?: boolean }) {
  const [index, setIndex] = useState(0);
  const [rotate, setRotate] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [speechAvailable, setSpeechAvailable] = useState(false);
  const [speechError, setSpeechError] = useState('');
  const [hovered, setHovered] = useState(false);
  const utterance = useRef<SpeechSynthesisUtterance | null>(null);
  const item = digest.items[index % Math.max(digest.items.length, 1)];
  useEffect(() => {
    setSpeechAvailable('speechSynthesis' in window && 'SpeechSynthesisUtterance' in window);
    return () => { if (utterance.current) window.speechSynthesis.cancel(); };
  }, []);
  useEffect(() => {
    if (!rotate || hovered || speaking || digest.items.length < 2) return;
    const timer = window.setInterval(() => { if (!document.hidden) setIndex((current) => (current + 1) % digest.items.length); }, 12_000);
    return () => window.clearInterval(timer);
  }, [rotate, hovered, speaking, digest.items.length]);
  const stopSpeech = () => { if (utterance.current) { window.speechSynthesis.cancel(); utterance.current = null; } setSpeaking(false); };
  const move = (delta: number) => { stopSpeech(); setSpeechError(''); setIndex((current) => (current + delta + digest.items.length) % digest.items.length); };
  const speak = () => {
    if (!item || !speechAvailable) return;
    if (speaking) { stopSpeech(); return; }
    setSpeechError('');
    const speech = new SpeechSynthesisUtterance(`${item.sourceName}。${item.title}。${item.summary}`.slice(0, 1000));
    speech.lang = /[\u4e00-\u9fff]/.test(item.title + item.summary) ? 'zh-CN' : 'en-US';
    speech.onend = () => { if (utterance.current === speech) { utterance.current = null; setSpeaking(false); } };
    speech.onerror = (event) => { if (utterance.current === speech) { utterance.current = null; setSpeaking(false); if (!['canceled', 'interrupted'].includes(event.error)) setSpeechError('当前浏览器暂时无法朗读，可打开原文阅读。'); } };
    utterance.current = speech; setSpeaking(true); window.speechSynthesis.speak(speech);
  };
  if (!item) return <section className="material-inset mb-7 flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5" aria-label="开屏资讯"><div className="flex min-w-0 items-start gap-3"><Radio size={18} className="mt-0.5 shrink-0 text-ink-500" aria-hidden/><div><h2 className="text-sm font-semibold text-ink-800">让行业动态，进入你的工作流。</h2><p className="mt-1 text-xs leading-5 text-ink-500">添加订阅 URL，在工作台阅读或朗读最新动态。</p></div></div><Link href="/information" className="inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-xs font-medium text-ink-700 hover:bg-cream-200">配置资讯来源<ArrowRight size={14} aria-hidden/></Link></section>;
  return <section className={`material-card overflow-hidden rounded-2xl ${compact ? 'mb-7 p-5 sm:p-6' : 'p-5 sm:p-8'}`} aria-label="开屏资讯" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} onFocusCapture={() => setHovered(true)} onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setHovered(false); }}>
    <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex min-w-0 items-center gap-2 text-xs text-ink-500"><Radio size={14} aria-hidden/><span className="font-medium">工作站简报</span><span aria-hidden>·</span><span className="truncate">{item.sourceName}</span>{item.stale && <span className="shrink-0">缓存内容</span>}</div><div className="flex items-center gap-1"><span className="mr-2 text-[11px] tabular-nums text-ink-400">{index % digest.items.length + 1} / {digest.items.length}</span><Button variant="ghost" className="h-11 w-11 px-0" aria-label="上一条资讯" disabled={digest.items.length < 2} onClick={() => move(-1)}><ChevronLeft size={16}/></Button><Button variant="ghost" className="h-11 w-11 px-0" aria-label="下一条资讯" disabled={digest.items.length < 2} onClick={() => move(1)}><ChevronRight size={16}/></Button></div></div>
    <article key={item.id} className="mt-4"><h2 className={`${compact ? 'text-lg sm:text-xl' : 'text-xl sm:text-2xl'} max-w-3xl font-semibold leading-relaxed text-ink-900`}>{item.title}</h2>{item.summary && <p className={`mt-3 max-w-3xl text-sm leading-7 text-ink-600 ${compact ? 'line-clamp-2' : 'line-clamp-4'}`}>{item.summary}</p>}
      {!compact && item.mediaUrl && <div className="mt-5 overflow-hidden rounded-xl bg-cream-100">{item.mediaKind === 'video' ? <video key={item.mediaUrl} controls playsInline preload="none" className="max-h-96 w-full" onPlay={() => { stopSpeech(); setRotate(false); }}><source src={item.mediaUrl}/>当前浏览器无法播放，请打开原文。</video> : <audio key={item.mediaUrl} controls preload="none" className="w-full" onPlay={() => { stopSpeech(); setRotate(false); }}><source src={item.mediaUrl}/>当前浏览器无法播放，请打开原文。</audio>}</div>}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3"><p className="text-[11px] text-ink-400">{item.publishedAt ? `发布于 ${new Date(item.publishedAt).toLocaleDateString('zh-CN')}` : '来源未提供发布时间'}{item.fetchedAt ? ` · 同步于 ${new Date(item.fetchedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : ''}</p><div className="flex flex-wrap items-center gap-1"><Button variant="ghost" className="min-h-11" disabled={!speechAvailable} onClick={speak} title={speechAvailable ? '使用当前浏览器的语音能力' : '当前浏览器不支持朗读'}>{speaking ? <VolumeX size={14}/> : <Volume2 size={14}/>}<span>{speaking ? '停止朗读' : '朗读摘要'}</span></Button><Button variant="ghost" className="min-h-11" disabled={digest.items.length < 2} onClick={() => setRotate((value) => !value)} aria-pressed={rotate}>{rotate ? <Pause size={13}/> : <Play size={13}/>}<span>{rotate ? '停止轮播' : '轮播'}</span></Button><a href={item.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-xs font-medium text-ink-700 hover:bg-cream-100">查看原文<ExternalLink size={13} aria-hidden/></a>{compact && <Link href="/information" className="inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-xs text-ink-500 hover:bg-cream-100">管理来源<ArrowRight size={13} aria-hidden/></Link>}</div></div>
    </article>{speechError && <p role="status" className="mt-2 text-xs text-ink-500">{speechError}</p>}
  </section>;
}

export function InformationBrief() {
  const load = useCallback((signal: AbortSignal) => informationApi.digest(signal), []);
  const resource = useDeliveryResource(load);
  if (resource.loading && !resource.data) return <div className="mb-7 h-24 animate-pulse rounded-2xl bg-cream-100 motion-reduce:animate-none" aria-label="正在同步资讯"/>;
  if (resource.error) return <div className="mb-7 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-cream-100 px-5 py-3 text-xs text-ink-500"><span>资讯暂未同步，不影响继续工作。</span><Button variant="ghost" onClick={() => void resource.reload()}>重新同步</Button></div>;
  return <InformationPlayer digest={resource.data ?? { items: [], sourceCount: 0, failedSources: 0 }} compact/>;
}
