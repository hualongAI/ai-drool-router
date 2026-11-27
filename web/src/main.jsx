// SPDX-FileCopyrightText: 2026 NoonWake.AI
// SPDX-License-Identifier: LGPL-3.0-or-later

import React, {memo, useCallback, useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Activity, ArrowLeft, ArrowRight, CheckCircle2, ChevronDown, Clock3, Code2, Droplets, Expand, ExternalLink, FileText, FlaskConical, Gauge, Languages, LoaderCircle, Moon, Palette, Pause, Play, RefreshCw, Search, ShieldCheck, Sun, TriangleAlert, X, XCircle} from 'lucide-react';
import {accountCategory, accountPage, answerText, candyAnswers, CATEGORIES, drawingPreview, filterDrawingRows, groupTiers, latest, logicStats, questionResult, responseExcerpt, resultLabel, showCandyMeme, stageLabel} from './view-model.js';
import {controlLabel, controlMessage, mergeMonitorState, setMonitorPaused} from './control-client.js';
import {readRun} from './run-client.js';
import {artifactUrl, isStaticDemo, stateUrl} from './endpoints.js';
import {LANGUAGES, LanguageProvider, tr, useI18n} from './i18n.js';
import droolingMeme from './assets/drooling-meme.jpg';
import './style.css';
import CostSummary from './cost-summary.jsx';
import DrawingSignals from './drawing-signals.jsx';
import {schedulerWarning} from './scheduler-warning.js';
import SelfTest from './SelfTest.jsx';

const FALLBACK_TITLE = 'AI 流口水降智调度';
// The two ways to use the page. The board stays the landing view: it is the public trust surface.
const VIEWS = ['board', 'selftest'];
const viewFromHash = () => location.hash === '#selftest' ? 'selftest' : 'board';
const REPO_URL = 'https://github.com/hualongAI/ai-drool-router';
const statusText = status => tr('status.' + (status || 'empty'));
const locale = () => document.documentElement.lang === 'en' ? 'en-US' : 'zh-CN';
const date = (value, options={}) => new Date(value*1000).toLocaleString(locale(),{timeZone:'Asia/Shanghai',hour12:false,...options});
const clock = value => date(value,{hour:'2-digit',minute:'2-digit'});
const duration = value => {if(value==null)return '--';const seconds=Math.round(value);return seconds<60?`${seconds}s`:`${Math.floor(seconds/60)}m ${seconds%60}s`;};
const tierOf = name => { const s=String(name||'?'); const base=s.includes(' · ')?s.split(' · ')[0]:(s.includes('-')?s.split('-')[0]:s); return base.trim()||'?'; };
const count = rows => ({pass:rows.filter(r=>r.status==='pass').length,fail:rows.filter(r=>r.status==='fail').length,error:rows.filter(r=>r.status==='error').length,quota:rows.filter(r=>r.status==='quota').length,active:rows.filter(r=>['running','pending'].includes(r.status)).length});

function Status({status,kind,row}) {
  const Icon = status==='pass'?CheckCircle2:status==='fail'?XCircle:status==='error'?TriangleAlert:status==='running'||status==='pending'?LoaderCircle:Clock3;
  return <span className={`status ${status}`}><Icon size={14} className={status==='running'?'spin':''}/>{resultLabel(row)||(kind==='drawing'&&status==='pass'?tr('status.generated'):statusText(status))}</span>;
}

function IconButton({title,children,...props}) {return <button className="icon-button" title={title} aria-label={title} {...props}>{children}</button>;}

function Toast({toast,onClose}) {
  useEffect(()=>{const timer=setTimeout(onClose,4500);return()=>clearTimeout(timer);},[toast.id,onClose]);
  return <div className={`control-toast ${toast.kind}`} role={toast.kind==='error'?'alert':'status'} aria-atomic="true">{toast.kind==='error'?<TriangleAlert size={18}/>:<CheckCircle2 size={18}/>}<span>{toast.message}</span><IconButton title={tr('modal.close')} onClick={onClose}><X size={15}/></IconButton></div>;
}

function ClientLabel({client}) {
  if (client?.codex_protocol_version) return <>Codex {client.codex_protocol_version}</>;
  if (client?.grok_protocol_version) return <>Grok {client.grok_protocol_version}</>;
  return <>{client?.protocol||tr('client.unknown')}</>;
}

function CompatibilityNote({error}) {
  if (/requires a newer version of Codex/i.test(error||'')) return <p className="compatibility-note">{tr('compat.clientVersion')}</p>;
  if (/响应超过 2 MB 安全上限/.test(error||'')) return <p className="compatibility-note">{tr('compat.streamLimit')}</p>;
  return null;
}

function Timeline({rows,selected,onSelect,kind,promptTitles,axis=true}) {
  const axisTicks = rows.length >= 9 ? [rows[Math.floor(rows.length/2)]] : [];
  const cellTitle = r => `${date(r.slot,{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})}${promptTitles?.[r.drawing]?` · ${promptTitles[r.drawing]}`:''} · ${resultLabel(r)||statusText(r.status)}`;
  return <div className="timeline-wrap"><div className="timeline" style={{gridTemplateColumns:`repeat(${rows.length},minmax(0,1fr))`}} aria-label={tr(kind==='candy'?'timeline.candy':'timeline.drawing')}>{rows.map((r,i)=><button key={r.slot} className={`cell ${r.status} ${r.id&&selected===r.id?'selected':''}`} aria-pressed={Boolean(r.id&&selected===r.id)} disabled={!r.id} onClick={()=>onSelect(r)} title={cellTitle(r)} aria-label={`${clock(r.slot)} ${resultLabel(r)||statusText(r.status)}`}><span className="sr-only">{i+1}</span></button>)}</div>{axis&&<div className="timeline-axis"><span>{date(rows[0].slot,{month:'2-digit',day:'2-digit'})} {clock(rows[0].slot)}</span>{axisTicks.map(r=><span key={r.slot}>{clock(r.slot)}</span>)}<span>{tr('timeline.now')}</span></div>}</div>;
}

function RoutingStatus({routing,circuit}) {
  const keys={protected:'routing.protected',blocked:'routing.blocked',circuit_open:'routing.circuitOpen',restored:'routing.restored',enabled:'routing.enabled',quota:'routing.quota',error:'routing.error'};
  if(!keys[routing?.action])return null;
  return <div className={`routing-note ${routing.action}`} title={routing.error_code||undefined}>{routing.action==='error'?<TriangleAlert size={15}/>:<Activity size={15}/>}<span>{tr(keys[routing.action])}{routing.action==='protected'&&circuit?.active?tr('routing.retest'):''}</span></div>;
}

function TestRow({kind,rows,selected,onSelect,promptTitles,axis=true}) {
  const stats=count(rows), current=latest(rows), completed=stats.pass+stats.fail;
  const logic=logicStats(rows), samples=kind==='candy'?logic.samples:completed, passed=kind==='candy'?logic.passed:stats.pass;
  const rate=samples?Math.round(passed/samples*1000)/10:null;
  const times=rows.filter(r=>r.duration!=null).map(r=>r.duration);
  return <section className="test-row"><div className="test-heading"><h3>{kind==='candy'?<Activity size={16}/>:<Palette size={16}/>} {tr(kind==='candy'?'kind.candy':'kind.drawing')}<span>{kind==='candy'?tr('verdict.double'):tr('prompt.drawing')}</span></h3><div className="test-stats"><strong className={rate==null?'muted':rate===100?'good':'warn'}>{rate==null?'--':rate+'%'}</strong><span>{passed}/{samples} {tr(kind==='candy'?'metric.firstPass':'metric.generated')}</span>{kind==='candy'&&logic.reviewed>0&&<span className="warn">{tr('metric.legacyReviews',{n:logic.reviewed})}</span>}{stats.error>0&&<span className="warn">{tr('metric.errors',{n:stats.error})}</span>}{stats.quota>0&&<span className="quota-text">{tr('metric.quota',{n:stats.quota})}</span>}{stats.active>0&&<span className="running-text">{tr('metric.pending',{n:stats.active})}</span>}<span className="average">{tr('metric.average',{value:duration(times.length?times.reduce((a,b)=>a+b,0)/times.length:null)})}</span></div>{current&&<Status status={current.status} kind={kind} row={current}/>}</div>
    <Timeline rows={rows} kind={kind} selected={selected} onSelect={onSelect} promptTitles={kind==='drawing'?promptTitles:undefined} axis={axis}/>
  </section>;
}

function ArtFrame({id,large=false,title}) {
  return <div className={large?'large-frame':'frame-window'}><iframe title={title||tr('art.frame')} src={artifactUrl(id)} sandbox="allow-scripts" referrerPolicy="no-referrer" loading="lazy" tabIndex={large?0:-1}/></div>;
}

function CandyPreview({row,onDetail,onDrawing}) {
  const [detail,setDetail]=useState(null),[error,setError]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    setDetail(null);setError('');
    readRun(row.id,controller.signal).then(result=>{if(!controller.signal.aborted)setDetail(result);})
      .catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return()=>controller.abort();
  },[row.id,row.status,row.phase,row.attempts]);
  return <section className="candy-preview" aria-label={tr('art.selectedAnswer')} aria-busy={!detail&&!error}>
    <div className="preview-heading"><span>{tr('art.selectedAnswer')}</span><span>{clock(row.slot)} · {duration(row.duration)}</span></div>
    <div className="candy-verdict"><Status status={row.status} kind="candy" row={row}/><span>{tr('modal.requests',{n:detail?.attempts??row.attempts??0})}</span></div>
    {error?<p className="candy-load-error" role="status">{error}</p>:!detail?<p className="candy-loading"><LoaderCircle size={15} className="spin"/>{tr('modal.loadingAnswer')}</p>:<>
      <div className="candy-answer-list">{candyAnswers(detail).map((answer,index)=><div className="candy-answer" key={index}>
        <div className="candy-answer-label"><span>{answer.label}</span><Status status={answer.status==='unknown'?'error':answer.status}/></div>
        <div className="candy-answer-values"><strong>{answerText(answer.answer)}</strong><span>{tr('modal.expected',{value:answerText(answer.expected)})}</span></div>
        {answer.response&&<p className="candy-excerpt">{responseExcerpt(answer.response)}</p>}
      </div>)}</div>
      {detail.error&&<p className="candy-request-error"><b>{detail.error_code}</b>{responseExcerpt(detail.error)}</p>}
    </>}
    <div className="preview-footer"><button className="text-button" onClick={onDrawing}><Palette size={13}/>{tr('art.backToArtwork')}</button><button className="text-button" onClick={()=>onDetail(row.id,'detail')}><FileText size={13}/>{tr('modal.record')}</button></div>
  </section>;
}

const Account=memo(function Account({account,onDetail,controlsEnabled,onControl,controlling,drawingFilter,promptTitles,showAxis=true}) {
  const [selected,setSelected]=useState(null);
  const drawings=filterDrawingRows(account.history.drawing, drawingFilter);
  const preview=drawingPreview(drawings,selected?.kind==='drawing'?selected.id:null), art=preview.art;
  const candy=selected?.kind==='candy'&&account.history.candy.find(row=>row.id===selected.id);
  const c=latest(account.history.candy), d=latest(account.history.drawing);
  useEffect(()=>{setSelected(current=>current?.kind==='drawing'?null:current);},[d?.id,d?.status]);
  const state=account.paused?'paused':account.configured===false?'unconfigured':[c,d].some(r=>r?.status==='error')?'error':[c,d].some(r=>r?.status==='fail')?'fail':[c,d].some(r=>r?.status==='quota')?'quota':[c,d].some(r=>['running','pending'].includes(r?.status))?'running':c?.status==='pass'&&d?.status==='pass'?'pass':'empty';
  const kindLabel=(()=>{const group=CATEGORIES.find(item=>item.id===accountCategory(account));return group?tr(group.labelKey):tr('account.typeUnsynced');})();
  // v9 lane row: identity, both timelines and the artwork thumb share one aligned
  // grid line across all 16 lanes; the candy answer sheet expands below the row.
  return <article className={`account lane ${state}`} data-account-id={account.id}>
    <div className="lane-grid">
      <div className="lane-id"><span className={`account-indicator ${state}`}/><div className="lane-title"><h2 title={kindLabel}>{account.name}</h2><span className="model-name">{account.model||tr('account.modelUnset')}</span></div><Status status={state}/><div className="lane-actions">{account.effort&&<span className="effort">{account.effort.toUpperCase()}</span>}{showCandyMeme(account.history.candy)&&<img className="candy-stamp" src={droolingMeme} width="60" height="60" alt={tr('meme.alt')} title={tr('meme.alt')} loading="lazy" decoding="async"/>}<button className={`account-control ${account.paused?'start':''}`} title={controlsEnabled?controlLabel(account.paused):tr('account.controlDisabled')} aria-label={controlLabel(account.paused)} aria-busy={Boolean(controlling)} disabled={!controlsEnabled||controlling} onClick={()=>onControl(account)}>{controlling?<LoaderCircle size={15} className="spin"/>:account.paused?<Play size={15}/>:<Pause size={15}/>}<span>{controlLabel(account.paused)}</span></button></div></div>
      <div className="lane-tests"><TestRow kind="candy" rows={account.history.candy} selected={candy?.id} onSelect={r=>setSelected({kind:'candy',id:r.id})} axis={showAxis}/><TestRow kind="drawing" rows={drawings} selected={candy?null:art?.id} onSelect={r=>setSelected({kind:'drawing',id:r.id})} promptTitles={promptTitles} axis={showAxis}/></div>
      <div className="lane-art"><div className="preview-heading"><span>{tr(preview.selected?'art.selected':preview.previous?'art.previous':'art.latest')}</span><span>{art?`${clock(art.slot)} · ${duration(art.duration)}`:tr('art.none')}</span></div>
        {art?.status==='pass'?<button className="preview-button" onClick={()=>onDetail(art.id,'preview')} title={tr('art.expand')}><ArtFrame id={art.id}/><span className="expand-label"><Expand size={16}/>{tr('art.expand')}</span></button>:<button className={`preview-empty ${art?.status||''}`} disabled={!art?.id} onClick={()=>onDetail(art.id,'detail')}>{art?.status==='error'?<TriangleAlert size={26}/>:['running','pending'].includes(art?.status)?<LoaderCircle size={26} className={art?.status==='running'?'spin':''}/>:<Palette size={26}/>}<strong>{art?statusText(art.status):tr('art.empty')}</strong><span>{art?.error||(art?.status==='running'?tr('art.running'):art?.status==='pending'?tr('art.pending'):art?.status==='quota'?tr('art.quota'):tr('art.noneRound'))}</span></button>}
        {preview.previous&&d&&<button className="preview-current" onClick={()=>onDetail(d.id,'detail')}><span>{tr('art.round')}</span><Status status={d.status} kind="drawing"/>{d.status==='error'&&<span className="preview-error-code">{d.error_code}</span>}</button>}
        {art?.status==='pass'&&<DrawingSignals key={art.id} signals={art.drawing_signals} compact/>}
      </div>
    </div>
    <RoutingStatus routing={account.routing} circuit={account.circuit}/>
    {candy&&<div className="lane-expansion"><CandyPreview key={candy.id} row={candy} onDetail={onDetail} onDrawing={()=>setSelected(null)}/></div>}
  </article>;
});

function RequestContext({detail}) {
  const requests=(detail.attempt_log||[]).filter(a=>a.request_id);
  if(!requests.length)return null;
  return <details className="request-context"><summary>{tr('modal.freshRequests',{n:requests.length})}</summary><p>{tr('modal.freshBody')}</p>{requests.map(a=><p key={a.request_id}>{tr('modal.attempt',{n:a.attempt})} · <code>{a.request_id}</code></p>)}</details>;
}

function QuestionEvidence({detail,rawOnly=false}) {
  if (detail.kind==='drawing'&&!rawOnly) return <><RequestContext detail={detail}/><h3>{tr('modal.sourceSignals')}</h3><DrawingSignals signals={detail.drawing_signals} expanded/><h3>{tr('modal.sentPrompt')}</h3>{detail.questions?.[0]?.title&&<p className="footnote">{detail.questions[0].title}</p>}<p className="prompt-text">{detail.prompt}</p><details className="request-context"><summary>{tr('modal.outputContract')}</summary><p>{detail.instructions}</p></details></>;
  if (!detail.questions?.length) return rawOnly?<pre>{detail.response||detail.error||tr('modal.noAnswer')}</pre>:<><RequestContext detail={detail}/><h3>{tr('modal.sentPrompt')}</h3><p className="prompt-text">{detail.prompt}</p>{detail.kind==='candy'&&<><p>{tr('modal.answerLine',{expected:answerText(detail.expected_answer),answer:answerText(detail.answer)})}</p><pre>{detail.response||tr('modal.noAnswer')}</pre></>}</>;
  return detail.questions.map((q,index)=>{
    const result=questionResult(detail,index);
    if(index>=candyAnswers(detail).length)return null;
    return <section className="question-evidence" key={`${q.id}-${index}`}>
      {index===0&&!rawOnly&&<RequestContext detail={detail}/>}
      <h3>{stageLabel(detail,index)} {result&&<Status status={result.status==='unknown'?'error':result.status}/>}</h3>
      {!rawOnly&&<><p className="prompt-text">{q.prompt}</p><p className="question-answer">{tr('modal.expected',{value:answerText(q.expected)})}<span>{tr('modal.modelAnswered',{value:answerText(result?.answer)})}</span></p><details><summary>{tr('modal.questionContract')}</summary><p>{q.instructions}</p><p className="footnote">{q.source}</p><p className="footnote">{tr('modal.bankVersion',{version:q.version,id:q.id})}</p></details></>}
      <pre>{result?.response||result?.error||tr('modal.waiting')}</pre>
    </section>;
  });
}

function Modal({selection,onClose,data}) {
  const cadence=Math.max(1,Math.round((data?.schedule?.regular_seconds||600)/60));
  const dialog=useRef(null), returnFocus=useRef(document.activeElement);
  const [detail,setDetail]=useState(null),[error,setError]=useState(''),[tab,setTab]=useState(selection.tab||'detail');
  useEffect(()=>{dialog.current?.showModal();return()=>{dialog.current?.close();returnFocus.current?.focus();};},[]);
  useEffect(()=>{if(selection.type==='prompts')return;const ctl=new AbortController();readRun(selection.id,ctl.signal).then(result=>{if(!ctl.signal.aborted)setDetail(result);}).catch(e=>{if(!ctl.signal.aborted)setError(e.message);});return()=>ctl.abort();},[selection]);
  const title=selection.type==='prompts'?tr('modal.rules'):detail?.name||tr('modal.record');
  return <dialog ref={dialog} className={tab==='preview'?'dialog fullscreen':'dialog'} onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{if(e.target===dialog.current)onClose();}}><div className="dialog-shell"><header className="dialog-header"><div><h2>{title}</h2>{detail&&<span>{tr(detail.kind==='candy'?'kind.candy':'kind.drawing')} · {date(detail.slot,{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})} · {detail.model} {detail.effort||''}</span>}</div><IconButton title={tr('modal.close')} onClick={onClose}><X size={20}/></IconButton></header>
      {selection.type==='prompts'?<div className="dialog-content">
        <h3>{tr('rules.candy.heading')}</h3><p>{tr('rules.candy.body')}</p>
        <p>{tr('rules.candy.judge')}</p>
        <h3>{tr('rules.candy.title')} <span className="good">{tr('rules.candy.answer')}</span></h3><p className="footnote">{tr('rules.verbatim')}</p><p className="prompt-text">{data.prompts.candy}</p><h3>{tr('rules.drawing.heading')}</h3><p>{tr('rules.drawing.body')}</p>{(data.drawings||[]).map(d=><p className="prompt-text" key={d.id}><strong>{d.title}</strong><br/>{d.prompt}</p>)}{!data.drawings&&<p className="prompt-text">{data.prompts.drawing}</p>}
        <h3>{tr('rules.pipeline.heading')}</h3><p>{tr('rules.method')}</p><p>{tr('rules.schedule',{n:cadence})}</p>
        <p>{tr('rules.scoring')}</p>
        <p>{tr('rules.circuit')}</p>
        <p>{tr('rules.recovery')}</p>
        <p>{tr('rules.pause')}</p>
      </div>:error?<div className="dialog-content error-text">{error}</div>:!detail?<div className="loading"><LoaderCircle className="spin"/>{tr('modal.loading')}</div>:<>
      <div className="tabs" role="tablist"><button role="tab" aria-selected={tab==='detail'} className={tab==='detail'?'active':''} onClick={()=>setTab('detail')}><FileText size={15}/>{tr('modal.tab.detail')}</button>{detail.artifact_url&&<button role="tab" aria-selected={tab==='preview'} className={tab==='preview'?'active':''} onClick={()=>setTab('preview')}><Expand size={15}/>{tr('modal.tab.artwork')}</button>}<button role="tab" aria-selected={tab==='source'} className={tab==='source'?'active':''} onClick={()=>setTab('source')}><Code2 size={15}/>{tr('modal.tab.source')}</button></div>
      {tab==='preview'&&detail.artifact_url?<ArtFrame id={detail.id} large title={`${detail.name} · ${tr('kind.drawing')}`}/>:tab==='source'?<div className="dialog-content"><QuestionEvidence detail={detail} rawOnly/></div>:<div className="dialog-content"><div className="result-meta"><Status status={detail.status} kind={detail.kind} row={detail}/><span>{tr('modal.elapsed',{value:duration(detail.duration)})}</span><span>{tr('modal.requests',{n:detail.attempts})}</span><span>{tr('detail.retry')}</span></div><p className="client-meta">{tr('detail.transport')} · <ClientLabel client={detail.request_client}/>{detail.kind==='candy'&&!detail.bank_version?tr('detail.legacy'):''}</p>{detail.error&&<div className="error-message"><TriangleAlert size={17}/><div><b>{detail.error_code}</b><p>{detail.error}</p><CompatibilityNote error={detail.error}/></div></div>}<QuestionEvidence detail={detail}/>{detail.attempt_log?.length>0&&<><h3>{tr('modal.requestLog')}</h3><div className="attempts">{detail.attempt_log.map(a=><div key={a.attempt}><span>{a.stage==null?tr('modal.request'):stageLabel(detail,a.stage)} · {tr('modal.attempt',{n:a.stage_attempt||a.attempt})}</span><Status status={a.status==='unknown'?'error':a.status} kind={detail.kind}/><span>{duration(a.seconds)}</span>{a.client&&<span><ClientLabel client={a.client}/></span>}{a.message&&<p>{a.message}</p>}</div>)}</div></>}{detail.actual_model&&<p className="footnote">{tr('modal.upstreamModel',{model:detail.actual_model})}</p>}</div>}</>}
    </div></dialog>;
}

function ThemeToggle() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  const flip = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('fullblood_theme', next); } catch (e) {}
    setTheme(next);
  };
  return <IconButton title={theme === 'dark' ? '切换亮色模式' : '切换深色模式'} onClick={flip}>{theme === 'dark' ? <Sun size={17}/> : <Moon size={17}/>}</IconButton>;
}

function LanguageSwitch() {
  const {language,setLanguage}=useI18n();
  return <div className="lang-switch" role="group" aria-label={tr('app.language')}><Languages size={15} aria-hidden="true"/>{LANGUAGES.map(item=><button key={item.id} type="button" className={language===item.id?'active':''} aria-pressed={language===item.id} title={item.label} onClick={()=>setLanguage(item.id)}>{item.short}</button>)}</div>;
}

function App() {
  const [data,setData]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(false),[selection,setSelection]=useState(null),[query,setQuery]=useState(''),[filter,setFilter]=useState('all'),[page,setPage]=useState(1),[tick,setTick]=useState(Date.now());
  const mounted=useRef(true),pending=useRef(null);
  const [toast,setToast]=useState(null),[busyControls,setBusyControls]=useState({});
  const [drawingFilter,setDrawingFilter]=useState('all'),[activeTier,setActiveTier]=useState(null);
  const [activeView,setActiveView]=useState(viewFromHash);
  const controlRequests=useRef(new Set()),toastSerial=useRef(0);
  const closeToast=useCallback(()=>setToast(null),[]);
  const openDetail=useCallback((id,tab)=>setSelection({id,tab}),[]);
  const refresh=useCallback(async()=>{if(pending.current)return;const ctl=new AbortController();pending.current=ctl;setLoading(true);try{const r=await fetch(stateUrl(),{signal:ctl.signal,cache:'no-store'});if(!r.ok)throw Error(tr('error.unavailable'));const result=await r.json();if(mounted.current){setData(current=>mergeMonitorState(current,result));setError('');}}catch(e){if(mounted.current&&e.name!=='AbortError')setError(tr('error.stale'));}finally{pending.current=null;if(mounted.current)setLoading(false);}},[]);
  useEffect(()=>{mounted.current=true;refresh();const a=setInterval(()=>{if(!document.hidden)refresh();},30000);const b=setInterval(()=>setTick(Date.now()),1000);return()=>{mounted.current=false;clearInterval(a);clearInterval(b);pending.current?.abort();};},[refresh]);
  useEffect(()=>{try{history.replaceState(null,'',activeView==='selftest'?'#selftest':location.pathname+location.search+'#board');}catch(e){}},[activeView]);
  // Arrow keys walk the two views, like the record dialog's tabs.
  const viewKeys=event=>{const index=VIEWS.indexOf(activeView),next=event.key==='ArrowRight'?(index+1)%VIEWS.length:event.key==='ArrowLeft'?(index+VIEWS.length-1)%VIEWS.length:event.key==='Home'?0:event.key==='End'?VIEWS.length-1:null;if(next==null)return;event.preventDefault();setActiveView(VIEWS[next]);document.getElementById('tab-'+VIEWS[next])?.focus();};
  const notify=useCallback(message=>{if(mounted.current)setToast({id:++toastSerial.current,kind:'success',message});},[]);
  // Scrollspy: the left rail follows the tier section currently on screen.
  useEffect(()=>{
    if(!data) return;
    const sections=[...document.querySelectorAll('.tier-section')];
    if(!sections.length) return;
    const observer=new IntersectionObserver(entries=>{
      const visible=entries.filter(e=>e.isIntersecting).sort((a,b)=>a.boundingClientRect.top-b.boundingClientRect.top)[0];
      if(visible) setActiveTier(visible.target.dataset.tier||null);
    },{rootMargin:'-15% 0px -65% 0px'});
    sections.forEach(section=>observer.observe(section));
    return ()=>observer.disconnect();
  },[data]);
  const control=useCallback(async account=>{
    if(controlRequests.current.has(account.id))return;
    controlRequests.current.add(account.id);setBusyControls(current=>({...current,[account.id]:true}));
    try{
      const updated=await setMonitorPaused(account);
      if(mounted.current){setData(current=>({...current,accounts:current.accounts.map(a=>a.id===account.id?{...a,...updated}:a)}));setToast({id:++toastSerial.current,kind:'success',message:controlMessage(updated.paused)});}
    }catch(e){if(mounted.current){setToast({id:++toastSerial.current,kind:'error',message:e.message});refresh();}}
    finally{controlRequests.current.delete(account.id);if(mounted.current)setBusyControls(current=>({...current,[account.id]:false}));}
  },[refresh]);
  if(!data)return <main className="boot"><Droplets size={36}/><h1>{FALLBACK_TITLE}</h1>{error?<><p>{error}</p><button className="command" onClick={refresh}><RefreshCw size={16}/>{tr('app.reconnect')}</button></>:<p><LoaderCircle size={17} className="spin"/>{tr('app.loading')}</p>}</main>;
  const controlsEnabled=Boolean(data.controls_enabled)&&!isStaticDemo();
  const cadenceMinutes=Math.max(1,Math.round((data.schedule?.regular_seconds||600)/60));
  const tierStatsServer=data.tier_stats||{tiers:[],overall:{rate:null,samples:0}};
  const rate=tierStatsServer.overall.rate;
  const allSlots=[...new Set(data.accounts.flatMap(a=>a.history.candy.map(r=>r.slot)))].sort((x,y)=>x-y).slice(-48);
  const errorAccounts=data.accounts.filter(a=>a.circuit?.active||['candy','drawing'].some(k=>['fail','error'].includes(latest(a.history[k])?.status))).length;
  const stale=tick/1000-(data.scheduler.last_account_sync||data.generated_at)>6300;
  const view=accountPage(data.accounts,{query,category:'all',status:filter,page,sort:'priority',direction:'desc'});
  const drawingsBank=data.drawings||[];
  const promptTitles=Object.fromEntries(drawingsBank.map(d=>[d.id,d.short]));
  const tierLabels=data.tier_labels||{};
  const tiers=groupTiers(view.accounts);
  const pager=<div className="pagination"><span>{tr('page.summary',{start:view.total?view.start+1:0,end:view.start+view.accounts.length,total:view.total})}</span><div><IconButton title={tr('page.prev')} disabled={view.page<=1} onClick={()=>setPage(view.page-1)}><ArrowLeft size={16}/></IconButton><span className="page-count">{tr('page.label',{page:view.page,pages:view.pages})}</span><IconButton title={tr('page.next')} disabled={view.page>=view.pages} onClick={()=>setPage(view.page+1)}><ArrowRight size={16}/></IconButton></div></div>;
  const platforms=[...new Set(data.accounts.map(a=>a.model).filter(Boolean))].join(' · ');
  return <><main className="dashboard">{isStaticDemo()&&<div className="demo-banner" role="note"><Droplets size={16}/><span>{tr('demo.banner')}</span><a href={REPO_URL + '#部署'} target="_blank" rel="noreferrer noopener">{tr('demo.link')}</a></div>}<header className="page-header"><div className="brand"><div className="brand-mark"><Droplets size={25}/></div><div><h1>{tr('app.title')||data.title||FALLBACK_TITLE}</h1><p>{platforms} <span>·</span> {tr('timeline.windowSlots',{n:allSlots.length})}</p></div></div><div className="header-actions"><span className="update-time">{tr('app.updated',{time:date(data.generated_at,{hour:'2-digit',minute:'2-digit',second:'2-digit'})})}</span><IconButton title={tr('app.refreshTitle')} disabled={loading} onClick={refresh}><RefreshCw size={17} className={loading?'spin':''}/></IconButton><span className="theme-toggle"><ThemeToggle/></span><LanguageSwitch/></div></header>
    <nav className="view-tabs" role="tablist" aria-label={tr('tabs.label')} onKeyDown={viewKeys}>
      <button type="button" role="tab" id="tab-board" aria-selected={activeView==='board'} tabIndex={activeView==='board'?0:-1} onClick={()=>setActiveView('board')}><Activity size={15} aria-hidden="true"/>{tr('tabs.board')}</button>
      <button type="button" role="tab" id="tab-selftest" aria-selected={activeView==='selftest'} tabIndex={activeView==='selftest'?0:-1} onClick={()=>setActiveView('selftest')}><FlaskConical size={15} aria-hidden="true"/>{tr('tabs.selftest')}</button>
      <span className="view-tabs-note">{tr(activeView==='board'?'tabs.noteBoard':'self.subtitle')}</span>
    </nav>
    {(error||data.scheduler.sync_error||stale||schedulerWarning(data.scheduler,data.accounts))&&<div className="connection-warning" hidden={activeView!=='board'}><TriangleAlert size={17}/>{error||data.scheduler.sync_error?.message||schedulerWarning(data.scheduler,data.accounts)||tr('error.warning')}</div>}
    <section className="console-band" aria-label={tr('overview.rate')} role="tabpanel" id="view-board" aria-labelledby="tab-board" hidden={activeView!=='board'}>
      <div className="console-rate">
        <span className="console-rate-label">{tr('app.subtitle')}</span>
        <strong className={rate==null?'placeholder':''}>{rate==null?'—':rate+'%'}</strong>
        <span className="console-rate-sub">{tr('overview.rate')} {tr('overview.window')} · {tr('tier.samples',{n:tierStatsServer.overall.samples})}</span>
      </div>
      <div className="console-tiers" role="list" aria-label={tr('rail.tiers')}>
        {tierStatsServer.tiers.map(t=><button type="button" role="listitem" key={t.tier} className="console-tier" title={tierLabels[t.tier]||t.tier} onClick={()=>{document.getElementById('tier-'+t.tier)?.scrollIntoView({behavior:'smooth',block:'start'});}}><span className="console-tier-name">{tierLabels[t.tier]||t.tier}</span><strong className={t.rate==null?'placeholder':''}>{t.rate==null?'—':t.rate+'%'}</strong><small>{t.tier}× · {tr('tier.samples',{n:t.samples})}</small></button>)}
      </div>
      <div className="console-facts">
        <span className={errorAccounts?'bad':'ok'}><i className={errorAccounts?'dot fail':'dot pass'}/>{errorAccounts?tr('overview.bad',{n:errorAccounts}):tr('overview.ok')}</span>
        <span title={tr('overview.cadenceTitle',{n:cadenceMinutes})}><Clock3 size={13}/>{tr('overview.cadence',{n:cadenceMinutes})}</span>
        <span><Activity size={13}/>{tr('timeline.windowSlots',{n:allSlots.length})}</span>
        <button className="text-button" onClick={()=>setSelection({type:'prompts'})}><FileText size={13}/>{tr('overview.rules')}</button>
      </div>
    </section>
    {isStaticDemo()&&<div className="hero-links" hidden={activeView!=='board'}><a className="command" href={REPO_URL} target="_blank" rel="noreferrer noopener"><ExternalLink size={15}/>{tr('app.hero.source')}</a><a className="command ghost" href={`${REPO_URL}#deploy`} target="_blank" rel="noreferrer noopener">{tr('app.hero.deploy')}</a></div>}
    <div id="account-results" className="board-shell" hidden={activeView!=='board'}><aside className="nav-rail">
      <div className="rail-group rail-tools">
        <label className="search"><Search size={15}/><input type="search" placeholder={tr('search.placeholder')} aria-label={tr('search.label')} value={query} onChange={e=>{setQuery(e.target.value);setPage(1);}}/></label>
        <label className="filter"><select aria-label={tr('filter.label')} value={filter} onChange={e=>{setFilter(e.target.value);setPage(1);}}><option value="all">{tr('filter.all')}</option><option value="issues">{tr('filter.issues')}</option></select><ChevronDown size={14}/></label>
      </div>
      <div className="rail-group" role="group" aria-label={tr('rail.tiers')}>
        <span className="rail-heading">{tr('rail.tiers')}</span>
        {tiers.map(({tier,accounts:group})=>{const tierRate=tierStatsServer.tiers.find(item=>item.tier===tier)?.rate;return <button key={tier} type="button" className={activeTier===tier?'active':''} aria-current={activeTier===tier?'true':undefined} onClick={()=>{setActiveTier(tier);document.getElementById('tier-'+tier)?.scrollIntoView({behavior:'smooth',block:'start'});}}><span className="rail-tier-name" title={tierLabels[tier]||tier}>{tierLabels[tier]||tier}</span><small>{tier}×{tierRate!=null?` · ${tierRate}%`:''}</small></button>;})}
      </div>
      {drawingsBank.length>1&&<div className="rail-group" role="group" aria-label={tr('rail.drawings')}>
        <span className="rail-heading">{tr('rail.drawings')}</span>
        {[{id:'all',short:tr('drawingFilter.all')},...drawingsBank].map(d=><button key={d.id} type="button" className={drawingFilter===d.id?'active':''} aria-pressed={drawingFilter===d.id} onClick={()=>setDrawingFilter(d.id)}>{d.short}</button>)}
      </div>}
      <div className="rail-legend" aria-label={tr('rail.legend')}>{['pass','fail','error','quota','running','empty'].map(s=><span key={s}><i className={`dot ${s}`}/>{statusText(s)}</span>)}</div>
      <details className="hero-points-details">
        <summary><Gauge size={15} aria-hidden="true"/><span>{tr('app.hero.how')}</span><ChevronDown size={15} className="hero-points-chevron" aria-hidden="true"/></summary>
        <p className="hero-body" title={tr('app.hero.body')}>{tr('app.hero.body')}</p>
        <ul className="hero-points">
          <li><Gauge size={15}/><span>{tr('app.hero.point.scope',{n:cadenceMinutes})}</span></li>
          <li><ShieldCheck size={15}/><span>{tr('app.hero.point.probe')}</span></li>
          <li><Activity size={15}/><span>{tr('app.hero.point.control')}</span></li>
        </ul>
      </details>
    </aside><div className="account-list">
      {tiers.map(({tier,accounts:group})=><section key={tier} id={'tier-'+tier} data-tier={tier} className="tier-section"><h3 className="tier-heading">{tierLabels[tier]||tier}<span>{tier}× · {tr('tier.models',{n:group.length})}</span></h3>{group.map((a,index)=><Account key={a.id} account={a} controlsEnabled={controlsEnabled} controlling={busyControls[a.id]} onControl={control} onDetail={openDetail} drawingFilter={drawingFilter} promptTitles={promptTitles} showAxis={index===group.length-1}/>)}</section>)}
      {!view.accounts.length&&<div className="no-results"><Search size={25}/><h2>{tr('empty.title')}</h2><button className="text-button" onClick={()=>{setQuery('');setFilter('all');setPage(1);}}>{tr('empty.clear')}</button></div>}
    </div></div>{view.pages>1&&<nav aria-label={tr('pagination.label')} className="bottom-pagination" hidden={activeView!=='board'}>{pager}</nav>}
    <SelfTest data={data} hidden={activeView!=='selftest'} onBoard={()=>setActiveView('board')} notify={notify}/>
    <footer className="page-footer"><span>{tr('app.title')?<>{tr('app.title')} <span className="sep">/</span></>:null}{tr('footer.by')}</span><span>{tr('footer.refresh')} <span className="sep">·</span> {tr('footer.retention')}</span></footer>
  </main>{selection&&<Modal key={selection.id||selection.type} selection={selection} onClose={()=>setSelection(null)} data={data}/>}{toast&&<Toast toast={toast} onClose={closeToast}/>}</>;
}

function Root(){
  const {language}=useI18n();
  // Remount on language change so every module-scope tr() call re-reads the active table.
  return <App key={language}/>;
}

createRoot(document.getElementById('root')).render(<LanguageProvider><Root/></LanguageProvider>);
