// SPDX-FileCopyrightText: 2026 NoonWake.AI
// SPDX-License-Identifier: LGPL-3.0-or-later

import React, {memo, useCallback, useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Activity, ArrowRight, CheckCircle2, ChevronDown, Clock3, Code2, Droplets, Expand, ExternalLink, FileText, FlaskConical, Languages, LoaderCircle, Moon, Palette, Pause, Play, RefreshCw, Search, Sparkles, Sun, TriangleAlert, X, XCircle} from 'lucide-react';
import {accountState, anomalies, answerText, bankPrompts, candyAnswers, filterAccounts, filterDrawingRows, gallery, groupRows, latest, liveFeed, logicStats, modelColumns, modelLabel, multLabel, overallStats, questionResult, responseExcerpt, resultLabel, showCandyMeme, sortGroupRows, stageLabel, tileStats} from './view-model.js';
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
const count = rows => ({pass:rows.filter(r=>r.status==='pass').length,fail:rows.filter(r=>r.status==='fail').length,error:rows.filter(r=>r.status==='error').length,quota:rows.filter(r=>r.status==='quota').length,active:rows.filter(r=>['running','pending'].includes(r.status)).length});
const SLOT_WINDOW = 48;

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
  return <dialog ref={dialog} className={tab==='preview'?'dialog fullscreen':'dialog'} onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{if(e.target===dialog.current)onClose();}}><div className="dialog-shell"><header className="dialog-header"><div><h2>{title}</h2>{detail&&<span>{tr(detail.kind==='candy'?'kind.candy':'kind.drawing')} · {date(detail.slot,{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})} · {detail.model} {detail.effort||''}</span>}</div><div className="dialog-header-actions">{detail?.artifact_url&&<a className="text-button dialog-art-link" href={artifactUrl(detail.id)} target="_blank" rel="noreferrer"><ExternalLink size={14}/>{tr('mx.openArt')}</a>}<IconButton title={tr('modal.close')} onClick={onClose}><X size={20}/></IconButton></div></header>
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

function Spark({ticks}) {
  return <span className="mx-spark" aria-hidden="true">{ticks.map((status,index)=><i key={index} className={status}/>)}</span>;
}

function KpiBand({data, columns, focused, onFocus}) {
  const overall = overallStats(data);
  const slots = new Set(data.accounts.flatMap(account=>account.history.candy.map(row=>row.slot))).size;
  return <section className="mx-kpi" aria-label={tr('mx.overall')}>
    <div className="mx-kpi-overall">
      <span>{tr('mx.overall')}</span>
      <strong className={overall.rate==null?'placeholder':''}>{overall.rate==null?'—':overall.rate+'%'}</strong>
      <small>{tr('mx.window')}</small>
    </div>
    <div className="mx-kpi-models">
      {columns.map(column=><button key={column.id} type="button" className={`mx-kpi-model ${focused===column.id?'active':''}`} aria-pressed={focused===column.id} onClick={()=>onFocus(focused===column.id?null:column.id)}>
        <span className="mx-kpi-model-name">{column.name}{column.isNew&&<em>{tr('mx.newBank')}</em>}</span>
        <strong>{column.avg==null?'—':column.avg+'%'}</strong>
        <small>{tr('mx.modelAvg')}</small>
      </button>)}
    </div>
    <div className="mx-kpi-meta">
      <strong>{data.accounts.length}</strong>
      <span>{tr('mx.targetsUnit')}</span>
      <small>{tr('mx.slots',{n:slots||SLOT_WINDOW})}</small>
    </div>
  </section>;
}

function Gallery({items, onOpen, onAll}) {
  const featured = items[0];
  const rest = items.slice(1,5);
  return <section className="mx-gallery">
    <div className="section-head"><h2>{tr('mx.gallery')}</h2><button className="link-btn" onClick={onAll}>{tr('mx.allWorks')}<ArrowRight size={14}/></button></div>
    {!featured?<div className="mx-gallery-empty"><Palette size={22}/><p>{tr('mx.galleryEmpty')}</p></div>:<div className="mx-gallery-body">
      <button className="mx-featured" onClick={()=>onOpen(featured)}>
        <div className="mx-art"><ArtFrame id={featured.run.id} title={featured.title}/></div>
        <span className="mx-zoom"><Expand size={14}/>{tr('mx.openArt')}</span>
        <div className="mx-featured-caption"><strong>{featured.title}</strong><span>{featured.modelName} · {featured.groupLabel} · {clock(featured.slot)}</span></div>
      </button>
      <div className="mx-gallery-grid">
        {rest.map(item=><button key={item.run.id} className="mx-gallery-item" onClick={()=>onOpen(item)}>
          <div className="mx-art"><ArtFrame id={item.run.id} title={item.title}/></div>
          <span className="mx-zoom small"><Expand size={12}/></span>
          <div className="mx-item-caption"><strong>{item.title}</strong><span>{item.modelName} · {item.groupLabel} · {clock(item.slot)}</span></div>
        </button>)}
      </div>
    </div>}
  </section>;
}

function GroupTile({row, onOpen, showAxis}) {
  if (!row.account) return <div className="mx-tile ghost"><span className="mx-tile-group">{row.label}</span><span className="mx-mult">{multLabel(row.multiplier)}</span><em>{tr('mx.unsupported')}</em></div>;
  const stats = tileStats(row.account);
  const state = accountState(row.account);
  return <button className={`mx-tile ${stats.status} ${state}`} onClick={()=>onOpen(row.account)} title={`${row.label} · ${row.account.model}`}>
    <div className="mx-tile-top">
      <span className="mx-tile-group">{row.label}</span>
      <span className="mx-mult">{multLabel(row.multiplier)}</span>
      <strong className={stats.rate==null?'placeholder':''}>{stats.rate==null?'—':stats.rate+'%'}</strong>
    </div>
    <div className="mx-tile-bottom">
      <Spark ticks={stats.spark}/>
      {row.account.paused
        ? <span className="mx-paused">{tr('mx.paused')}</span>
        : <i className={`mx-dot ${stats.status}`} title={tr(stats.status==='stable'?'mx.stable':'mx.fluctuating')}/>}
    </div>
    {showAxis && <div className="mx-tile-axis"><span>{tr('timeline.windowSlots',{n:SLOT_WINDOW})}</span></div>}
  </button>;
}

function ModelColumn({column, data, focused, onFocus, onOpen, sort, direction, filtered}) {
  // A search must not turn every non-matching group into a dashed "not open"
  // cell: those rows describe the product matrix, not the filtered result.
  const rows = sortGroupRows(groupRows(column.accounts, column.id), sort, direction)
    .filter(row => row.account || !filtered);
  const bank = bankPrompts(data, column.id);
  return <section className={`mx-model ${column.isNew?'is-new':''} ${focused&&focused!==column.id?'dim':''} ${focused===column.id?'focused':''}`}>
    <button className="mx-model-head" onClick={()=>onFocus(focused===column.id?null:column.id)}>
      <div className="mx-model-title"><h2>{column.name}</h2><span>{column.code}</span></div>
      <div className="mx-model-avg"><span>{tr('mx.modelAvg')}</span><strong>{column.avg==null?'—':column.avg+'%'}</strong></div>
    </button>
    {column.isNew && <div className="mx-bank-chip"><Sparkles size={13}/>{tr('mx.newBank')}</div>}
    <div className="mx-tiles">
      {rows.map((row,index)=><GroupTile key={row.group} row={row} onOpen={onOpen} showAxis={index===rows.length-1}/>)}
    </div>
    {bank.length>0 && <div className="mx-bank-list">{bank.map(prompt=><span key={prompt.id} title={prompt.title}>{prompt.short}</span>)}</div>}
  </section>;
}

function LiveRail({data, accounts, drawingFilter, onDrawingFilter, query, onQuery, sort, direction, onSort, onRules}) {
  const feed = liveFeed(accounts, 6);
  const issues = anomalies(accounts, 2);
  const prompts = data.drawings || [];
  return <aside className="mx-rail">
    <div className="mx-rail-card mx-tools">
      <label className="search"><Search size={15}/><input type="search" placeholder={tr('mx.search')} aria-label={tr('mx.search')} value={query} onChange={event=>onQuery(event.target.value)}/></label>
      <label className="filter"><select aria-label={tr('mx.sort')} value={sort} onChange={event=>onSort(event.target.value)}><option value="group">{tr('mx.sort.group')}</option><option value="rate">{tr('mx.sort.rate')}</option><option value="stability">{tr('mx.sort.stability')}</option><option value="priority">{tr('mx.sort.priority')}</option><option value="cost">{tr('mx.sort.cost')}</option></select><ChevronDown size={14}/></label>
      <label className="filter"><select aria-label={tr('mx.sort')} value={direction} onChange={event=>onSort(sort, event.target.value)}><option value="desc">{tr('mx.desc')}</option><option value="asc">{tr('mx.asc')}</option></select><ChevronDown size={14}/></label>
    </div>
    {prompts.length>1&&<div className="mx-rail-card">
      <h3>{tr('rail.drawings')}</h3>
      <div className="mx-chips">
        <button className={drawingFilter==='all'?'active':''} aria-pressed={drawingFilter==='all'} onClick={()=>onDrawingFilter('all')}>{tr('drawingFilter.all')}</button>
        {prompts.map(prompt=><button key={prompt.id} className={drawingFilter===prompt.id?'active':''} aria-pressed={drawingFilter===prompt.id} onClick={()=>onDrawingFilter(prompt.id)}>{prompt.short}</button>)}
      </div>
    </div>}
    <div className="mx-rail-card">
      <h3>{tr('mx.legend')}</h3>
      <div className="mx-legend">{['pass','fail','error','quota','running','empty'].map(status=><span key={status}><i className={`dot ${status}`}/>{statusText(status)}</span>)}</div>
      <button className="text-button mx-rules" onClick={onRules}><FileText size={13}/>{tr('overview.rules')}</button>
    </div>
    <div className="mx-rail-card">
      <h3><Activity size={14}/>{tr('mx.live')}<span>{tr('mx.liveSub',{n:feed.length})}</span></h3>
      <ul className="mx-feed">{feed.map((item,index)=><li key={`${item.run.id}-${index}`}>
        <span className="mx-feed-time">{clock(item.run.slot)}</span>
        <span className="mx-feed-what"><b>{item.groupLabel}</b> · {item.modelName}</span>
        <span className={`mx-feed-status ${item.status}`}>{item.status==='pass'?<CheckCircle2 size={13}/>:<XCircle size={13}/>}{tr(item.status==='pass'?'mx.pass':'mx.fail')}</span>
      </li>)}</ul>
    </div>
    {issues.length>0&&<div className="mx-rail-card warn">
      <h3><TriangleAlert size={14}/>{tr('mx.anomalies')}<span>{tr('mx.anomaliesSub',{n:issues.length})}</span></h3>
      <ul className="mx-anomalies">{issues.map((item,index)=><li key={`${item.account.id}-${index}`}>
        <span className="mx-feed-time">{clock(item.slot)}</span>
        <div><strong>{item.modelName} · {item.groupLabel}</strong><span>{tr(item.status==='fail'?'mx.fail':'status.'+item.status)}</span></div>
      </li>)}</ul>
    </div>}
    {data.costs && <CostSummary data={data}/>}
  </aside>;
}

function DetailDrawer({account, data, drawingFilter, onDrawingFilter, onOpenRun, onClose, controlsEnabled, controlling, onControl}) {
  const dialog = useRef(null);
  const [selectedCandy, setSelectedCandy] = useState(null);
  useEffect(()=>{dialog.current?.showModal();return()=>dialog.current?.close();},[]);
  useEffect(()=>{setSelectedCandy(null);},[account.id]);
  const stats = tileStats(account);
  const candyRows = account.history.candy;
  const drawings = filterDrawingRows(account.history.drawing, drawingFilter);
  const candy = selectedCandy && candyRows.find(row=>row.id===selectedCandy) || latest(candyRows);
  const bank = bankPrompts(data, account.model);
  const promptTitles = Object.fromEntries((data.drawings||[]).map(prompt=>[prompt.id, prompt.short]));
  return <dialog ref={dialog} className="mx-drawer" onCancel={event=>{event.preventDefault();onClose();}} onClick={event=>{if(event.target===dialog.current)onClose();}}>
    <div className="mx-drawer-shell">
      <header className="mx-drawer-head">
        <div>
          <span className="mx-kicker">{tr('mx.drawer')}</span>
          <h2>{account.group_label || account.name} × {modelLabel(account.model)}</h2>
          <p>{tr('mx.weight')} {account.multiplier!=null?multLabel(account.multiplier):'—'} · {tr('mx.lastSlots',{n:SLOT_WINDOW})}</p>
        </div>
        <div className="dialog-header-actions">
          <span className={`mx-status-pill ${stats.status}`}>{tr(stats.status==='stable'?'mx.stable':stats.status==='paused'?'mx.paused':'mx.fluctuating')}</span>
          <button className={`account-control ${account.paused?'start':''}`} disabled={!controlsEnabled||controlling} onClick={()=>onControl(account)}>{controlling?<LoaderCircle size={15} className="spin"/>:account.paused?<Play size={15}/>:<Pause size={15}/>}<span>{controlLabel(account.paused)}</span></button>
          <IconButton title={tr('modal.close')} onClick={onClose}><X size={18}/></IconButton>
        </div>
      </header>
      <div className="mx-drawer-body">
        <div className="mx-drawer-rate"><strong>{stats.rate==null?'—':stats.rate+'%'}</strong><span>{tr('mx.overall')}</span></div>
        <TestRow kind="candy" rows={candyRows} selected={candy?.id} onSelect={row=>setSelectedCandy(row.id)} axis={false}/>
        <TestRow kind="drawing" rows={drawings} selected={null} onSelect={row=>onOpenRun(row.id,'preview')} promptTitles={promptTitles} axis={false}/>
        {bank.length>0&&<section className="mx-drawer-section"><h3>{tr('rail.drawings')}</h3><div className="mx-chips">{[{id:'all',short:tr('drawingFilter.all')},...bank].map(prompt=><button key={prompt.id} className={drawingFilter===prompt.id?'active':''} aria-pressed={drawingFilter===prompt.id} onClick={()=>onDrawingFilter(prompt.id)}>{prompt.short}</button>)}</div></section>}
        {candy?.id&&<CandyPreview key={candy.id} row={candy} onDetail={onOpenRun} onDrawing={()=>setSelectedCandy(null)}/>}
        <RoutingStatus routing={account.routing} circuit={account.circuit}/>
        <footer className="mx-drawer-foot">
          <button className="ghost-btn" onClick={()=>onOpenRun(candy?.id||account.history.candy.at(-1)?.id,'detail')}>{tr('mx.fullRecord')}</button>
          <button className="primary-btn" onClick={onClose}>{tr('modal.close')}</button>
        </footer>
      </div>
    </div>
  </dialog>;
}

function WorksDialog({open, items, onClose, onOpen}) {
  const dialog = useRef(null);
  useEffect(()=>{
    const node = dialog.current;
    if(!node) return undefined;
    if(open && !node.open) node.showModal();
    if(!open && node.open) node.close();
    return ()=>node.close();
  },[open]);
  return <dialog ref={dialog} className="mx-works" onCancel={event=>{event.preventDefault();onClose();}} onClick={event=>{if(event.target===dialog.current)onClose();}}>
    <div className="mx-works-shell">
      <header><div><span className="mx-kicker">{tr('mx.works')}</span><h2>{tr('mx.works')}</h2><p>{tr('mx.worksSub')}</p></div><IconButton title={tr('modal.close')} onClick={onClose}><X size={18}/></IconButton></header>
      <div className="mx-works-grid">{items.map(item=><button key={item.run.id} onClick={()=>onOpen(item)}>
        <div className="mx-art"><ArtFrame id={item.run.id} title={item.title}/></div>
        <strong>{item.title}</strong><span>{item.modelName} · {item.groupLabel} · {clock(item.slot)}</span>
      </button>)}</div>
    </div>
  </dialog>;
}

function App() {
  const [data,setData]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(false),[selection,setSelection]=useState(null);
  const [query,setQuery]=useState(''),[tick,setTick]=useState(Date.now());
  const [toast,setToast]=useState(null),[busyControls,setBusyControls]=useState({});
  const [drawingFilter,setDrawingFilter]=useState('all'),[activeView,setActiveView]=useState(viewFromHash);
  const [focused,setFocused]=useState(null),[drawer,setDrawer]=useState(null),[worksOpen,setWorksOpen]=useState(false);
  const [sort,setSort]=useState('group'),[direction,setDirection]=useState('asc');
  const mounted=useRef(true),pending=useRef(null);
  const controlRequests=useRef(new Set()),toastSerial=useRef(0);
  const closeToast=useCallback(()=>setToast(null),[]);
  const openDetail=useCallback((id,tab)=>setSelection({id,tab}),[]);
  const refresh=useCallback(async()=>{if(pending.current)return;const ctl=new AbortController();pending.current=ctl;setLoading(true);try{const r=await fetch(stateUrl(),{signal:ctl.signal,cache:'no-store'});if(!r.ok)throw Error(tr('error.unavailable'));const result=await r.json();if(mounted.current){setData(current=>mergeMonitorState(current,result));setError('');}}catch(e){if(mounted.current&&e.name!=='AbortError')setError(tr('error.stale'));}finally{pending.current=null;if(mounted.current)setLoading(false);}},[]);
  useEffect(()=>{mounted.current=true;refresh();const a=setInterval(()=>{if(!document.hidden)refresh();},30000);const b=setInterval(()=>setTick(Date.now()),1000);return()=>{mounted.current=false;clearInterval(a);clearInterval(b);pending.current?.abort();};},[refresh]);
  useEffect(()=>{try{history.replaceState(null,'',activeView==='selftest'?'#selftest':location.pathname+location.search+'#board');}catch(e){}},[activeView]);
  const viewKeys=event=>{const index=VIEWS.indexOf(activeView),next=event.key==='ArrowRight'?(index+1)%VIEWS.length:event.key==='ArrowLeft'?(index+VIEWS.length-1)%VIEWS.length:event.key==='Home'?0:event.key==='End'?VIEWS.length-1:null;if(next==null)return;event.preventDefault();setActiveView(VIEWS[next]);document.getElementById('tab-'+VIEWS[next])?.focus();};
  const notify=useCallback(message=>{if(mounted.current)setToast({id:++toastSerial.current,kind:'success',message});},[]);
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
  const visible=filterAccounts(data.accounts,query);
  const columns=modelColumns(visible, data.model_stats);
  const works=gallery(data,visible,drawingFilter);
  const errorAccounts=data.accounts.filter(a=>a.circuit?.active||['candy','drawing'].some(k=>['fail','error'].includes(latest(a.history[k])?.status))).length;
  const stale=tick/1000-(data.scheduler.last_account_sync||data.generated_at)>6300;
  const drawingBank=data.drawings||[];
  return <><main className="dashboard">
    {isStaticDemo()&&<div className="demo-banner" role="note"><Droplets size={16}/><span>{tr('demo.banner')}</span><a href={REPO_URL + '#部署'} target="_blank" rel="noreferrer noopener">{tr('demo.link')}</a></div>}
    <header className="page-header"><div className="brand"><div className="brand-mark"><Droplets size={25}/></div><div><h1>{tr('app.title')||data.title||FALLBACK_TITLE}</h1><p>{tr('mx.subtitle')}</p></div></div><div className="header-actions"><span className="update-time">{tr('app.updated',{time:date(data.generated_at,{hour:'2-digit',minute:'2-digit',second:'2-digit'})})}</span><IconButton title={tr('app.refreshTitle')} disabled={loading} onClick={refresh}><RefreshCw size={17} className={loading?'spin':''}/></IconButton><span className="theme-toggle"><ThemeToggle/></span><LanguageSwitch/></div></header>
    <nav className="view-tabs" role="tablist" aria-label={tr('tabs.label')} onKeyDown={viewKeys}>
      <button type="button" role="tab" id="tab-board" aria-selected={activeView==='board'} tabIndex={activeView==='board'?0:-1} onClick={()=>setActiveView('board')}><Activity size={15} aria-hidden="true"/>{tr('tabs.board')}</button>
      <button type="button" role="tab" id="tab-selftest" aria-selected={activeView==='selftest'} tabIndex={activeView==='selftest'?0:-1} onClick={()=>setActiveView('selftest')}><FlaskConical size={15} aria-hidden="true"/>{tr('tabs.selftest')}</button>
      <span className="view-tabs-note">{tr(activeView==='board'?'tabs.noteBoard':'self.subtitle')}</span>
    </nav>
    {(error||data.scheduler.sync_error||stale||schedulerWarning(data.scheduler,data.accounts))&&<div className="connection-warning" hidden={activeView!=='board'}><TriangleAlert size={17}/>{error||data.scheduler.sync_error?.message||schedulerWarning(data.scheduler,data.accounts)||tr('error.warning')}</div>}
    <div id="view-board" role="tabpanel" aria-labelledby="tab-board" hidden={activeView!=='board'}>
      <KpiBand data={data} columns={columns} focused={focused} onFocus={setFocused}/>
      <Gallery items={works} onOpen={item=>setSelection({id:item.run.id,tab:'preview'})} onAll={()=>setWorksOpen(true)}/>
      <div className="mx-board">
        <div className="mx-columns">
          {columns.map(column=><ModelColumn key={column.id} column={column} data={data} focused={focused} onFocus={setFocused} onOpen={setDrawer} sort={sort} direction={direction} filtered={Boolean(query.trim())}/>)}
          {!columns.length&&<div className="no-results"><Search size={25}/><h2>{tr('mx.emptyFilter')}</h2><button className="text-button" onClick={()=>{setQuery('');setDrawingFilter('all');}}>{tr('mx.clearFilter')}</button></div>}
        </div>
        <LiveRail data={data} accounts={data.accounts} drawingFilter={drawingFilter} onDrawingFilter={setDrawingFilter}
          query={query} onQuery={setQuery} sort={sort} direction={direction}
          onSort={(key, dir)=>{if(dir)setDirection(dir);else setSort(key);}} onRules={()=>setSelection({type:'prompts'})}/>
      </div>
    </div>
    <SelfTest data={data} hidden={activeView!=='selftest'} onBoard={()=>setActiveView('board')} notify={notify}/>
    <footer className="page-footer"><span>{tr('app.title')?<>{tr('app.title')} <span className="sep">/</span></>:null}{tr('footer.by')}</span><span>{tr('footer.refresh')} <span className="sep">·</span> {tr('footer.retention')}</span></footer>
  </main>{selection&&<Modal key={selection.id||selection.type} selection={selection} onClose={()=>setSelection(null)} data={data}/>}{drawer&&<DetailDrawer key={drawer.id} account={drawer} data={data} drawingFilter={drawingFilter} onDrawingFilter={setDrawingFilter} onOpenRun={openDetail} onClose={()=>setDrawer(null)} controlsEnabled={controlsEnabled} controlling={Boolean(busyControls[drawer.id])} onControl={control}/>}<WorksDialog open={worksOpen} items={works} onClose={()=>setWorksOpen(false)} onOpen={item=>{setWorksOpen(false);setSelection({id:item.run.id,tab:'preview'});}}/>{toast&&<Toast toast={toast} onClose={closeToast}/>}</>;
}

function Root(){
  const {language}=useI18n();
  // Remount on language change so every module-scope tr() call re-reads the active table.
  return <App key={language}/>;
}

createRoot(document.getElementById('root')).render(<LanguageProvider><Root/></LanguageProvider>);
