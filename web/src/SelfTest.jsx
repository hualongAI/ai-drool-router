// SPDX-FileCopyrightText: 2026 NoonWake.AI
// SPDX-License-Identifier: LGPL-3.0-or-later

// 自助检测: the visitor's own key and question, one fresh request per target, built exactly like
// the board's probe. A key lives in this component's memory only; the history never contains one.
import React,{memo,useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Activity, ChevronDown, CircleAlert, CircleCheck, CircleX, Clock3, Coins, Copy, Cpu, Download, Eye, EyeOff, FileCode2, FlaskConical, Info, ListChecks, LoaderCircle, Monitor, Play, Plus, RotateCcw, Route, Send, Server, ShieldCheck, Square, Timer, Trash2, TriangleAlert, X} from 'lucide-react';
import {tr} from './i18n-core.js';
import {isStaticDemo, endpoint} from './endpoints.js';
import DrawingSignals from './drawing-signals.jsx';
import {CUSTOM_INSTRUCTIONS, EFFORTS, FALLBACK_INSTRUCTIONS, LIMITS, PROTOCOLS, autoProtocol, previewDocument} from './selftest/protocol.js';
import {keySourceMessage, keyTail, listModels, listPanelKeys, looksLikeKey, normalizeKey, readEmbeddedParams} from './selftest/keys.js';
import {appendHistory, clearHistory, readHistory, removeFromHistory} from './selftest/history.js';
import {runSelfTest} from './selftest/run.js';

const SPIN_AFTER = 60, HINT_AFTER = 15, REFERENCE_LIMIT = 500;
const ENDPOINT_PATH = {responses: '/v1/responses', chat: '/v1/chat/completions', messages: '/v1/messages', gemini: '/v1beta/models/{model}:streamGenerateContent'};
const PROTOCOL_NAME = {auto: 'self.form.protocol.auto', responses: 'self.form.protocol.responses', chat: 'self.form.protocol.chat', messages: 'self.form.protocol.messages', gemini: 'self.form.protocol.gemini'};
const locale = () => document.documentElement.lang === 'en' ? 'en-US' : 'zh-CN';
const stamp = (value, options = {}) => new Date(value).toLocaleString(locale(), {timeZone: 'Asia/Shanghai', hour12: false, ...options});
const clock = value => stamp(value, {hour: '2-digit', minute: '2-digit', second: '2-digit'});
const short = value => stamp(value, {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'});
const thousands = value => value == null || !Number.isFinite(Number(value)) ? '—' : Number(value).toLocaleString('en-US');
// One rule for every duration on the page: tenths below 100 s, minutes above.
const seconds = value => {
  if (value == null || !Number.isFinite(value)) return '—';
  if (value < 100) return value.toFixed(1) + 's';
  const total = Math.round(value);
  return Math.floor(total / 60) + 'm ' + total % 60 + 's';
};
// Output tokens a second, once the first text is in. Unknown until the gateway reports usage.
// Tokens per second over the output window. A window under a second says more about how the answer was
// chunked than about speed, so it is not turned into a number.
const speed = item => {
  if (item.firstText == null || !item.usage?.output_tokens || item.elapsed - item.firstText < 1) return '—';
  return Math.round(item.usage.output_tokens / (item.elapsed - item.firstText)) + ' tok/s';
};
const endpointLabel = (wire, model) => 'POST ' + (ENDPOINT_PATH[wire] || '').replace('{model}', model);

/* ---------- status chips on the board's own vocabulary ---------- */
const CHIP = {pass: CircleCheck, fail: CircleX, error: TriangleAlert, running: LoaderCircle, stopped: Square};
function Chip({status, children, live}) {
  const Icon = CHIP[status] || CircleAlert;
  return <span className={`status ${status}`}><Icon size={14} className={status === 'running' ? 'spin' : undefined} aria-hidden="true"/>{children}{live != null && <b>{live}</b>}</span>;
}
const GRADE_LABEL = {pass: 'self.grade.pass', fail: 'self.grade.fail', unknown: 'self.grade.unknown'};
const GradeChip = ({grade}) => <Chip status={grade.status === 'pass' ? 'pass' : 'fail'}>{tr(GRADE_LABEL[grade.status] || 'self.grade.unknown')}</Chip>;

/* ---------- answer text: paragraphs, lists, bold and inline code; never raw HTML ---------- */
function Inline({text}) {
  return String(text).split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, index) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) return <b key={index}>{part.slice(2, -2)}</b>;
    if (/^`[^`]+`$/.test(part)) return <code key={index}>{part.slice(1, -1)}</code>;
    return part ? <React.Fragment key={index}>{part}</React.Fragment> : null;
  });
}
function Answer({text}) {
  const blocks = [];
  let list = null;
  const close = () => { if (list) { blocks.push(list.ordered ? <ol key={blocks.length}>{list.items}</ol> : <ul key={blocks.length}>{list.items}</ul>); list = null; } };
  String(text ?? '').split('\n').forEach(line => {
    const item = line.match(/^\s*[-*•]\s+(.*)$/) || line.match(/^\s*\d+[.、)]\s+(.*)$/);
    if (item) {
      const ordered = /^\s*\d/.test(line);
      if (!list || list.ordered !== ordered) { close(); list = {ordered, items: []}; }
      list.items.push(<li key={list.items.length}><Inline text={item[1]}/></li>);
      return;
    }
    close();
    if (line.trim()) blocks.push(<p key={blocks.length}><Inline text={line.trim()}/></p>);
  });
  close();
  return <div className="answer" tabIndex={0}>{blocks.length ? blocks : <p className="muted">{tr('self.live.waiting')}</p>}</div>;
}

/* ---------- the model's HTML, running in a frame that cannot reach this page ---------- */
function PreviewFrame({html, onError}) {
  const frame = useRef(null);
  const [rendered, setRendered] = useState(false);
  const done = useRef(false);
  useEffect(() => {
    const view = frame.current;
    if (!view) return undefined;
    let sent = false;
    const onMessage = event => {
      if (event.source !== view.contentWindow) return;
      if (!sent && event.data?.type === 'selftest-preview-ready') { sent = true; view.contentWindow.postMessage({type: 'selftest-preview', html}, '*'); }
      // The frame is sandboxed, so this receipt is the only way to know the answer is on screen.
      else if (event.data?.type === 'selftest-preview-rendered') { done.current = true; setRendered(true); }
    };
    // No ready signal: the frame could not be loaded. No rendered signal: the answer's own script never returned.
    const timer = setTimeout(() => { if (!sent || !done.current) onError?.(); }, 15000);
    addEventListener('message', onMessage);
    return () => { clearTimeout(timer); removeEventListener('message', onMessage); };
  }, [html, onError]);
  return <iframe ref={frame} data-rendered={rendered || undefined} title={tr('self.preview.frameTitle')} src={endpoint('/api/selftest/preview-frame')} sandbox="allow-scripts" referrerPolicy="no-referrer"/>;
}

function PreviewDialog({model, html, onClose}) {
  const dialog = useRef(null), back = useRef(document.activeElement);
  const [failed, setFailed] = useState(false);
  useEffect(() => { dialog.current?.showModal(); return () => { dialog.current?.close(); back.current?.focus(); }; }, []);
  return <dialog ref={dialog} className="dialog fullscreen selftest-preview" onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === dialog.current) onClose(); }}>
    <div className="dialog-shell"><header className="dialog-header"><div><h2>{model} · {tr('self.preview.title')}</h2><span>{tr('self.preview.note')}</span></div>
      <button type="button" className="icon-button" title={tr('modal.close')} aria-label={tr('modal.close')} onClick={onClose}><X size={20}/></button></header>
      {failed ? <div className="dialog-content error-text" role="alert">{tr('self.preview.failed')}</div>
        : <div className="selftest-frame"><PreviewFrame html={html} onError={() => setFailed(true)}/></div>}
    </div>
  </dialog>;
}

/* ---------- one target's result ---------- */
function Beat({item}) {
  const wait = item.firstData ?? 0, first = item.firstText ?? item.elapsed;
  const step = item.elapsed / 48 <= 0.5 ? 0.5 : Math.ceil(item.elapsed / 48);
  const count = Math.max(1, Math.ceil(item.elapsed / step));
  const cells = Array.from({length: count}, (_, index) => (index + 1) * step <= wait ? 'wait' : index * step >= first ? 'out' : 'think');
  return <div className="beat">
    <div className="beat-head"><span>{tr('self.beat.title', {step: step < 1 ? step : step + tr('self.beat.seconds')})}</span>
      <span className="beat-legend"><span><i className="dot empty" aria-hidden="true"/>{tr('self.beat.wait', {n: wait.toFixed(1)})}</span>
        <span><i className="dot running" aria-hidden="true"/>{tr('self.beat.think', {n: Math.max(0, first - wait).toFixed(1)})}{item.usage?.reasoning_tokens ? ' · ' + thousands(item.usage.reasoning_tokens) + ' tok' : ''}</span>
        <span><i className="dot pass" aria-hidden="true"/>{tr('self.beat.out', {n: Math.max(0, item.elapsed - first).toFixed(1)})}</span></span></div>
    <div className="beat-cells" style={{gridTemplateColumns: `repeat(${count},minmax(0,1fr))`}} aria-hidden="true">{cells.map((name, index) => <i key={index} className={name}/>)}</div>
    <div className="beat-axis"><span>{tr('self.beat.start')}</span><span>{tr('self.beat.first', {n: first.toFixed(1)})}</span><span>{tr('self.beat.end', {n: item.elapsed.toFixed(1)})}</span></div>
  </div>;
}
const Metrics = ({item}) => <dl className="metrics">
  <div><dt>{tr('self.metric.firstText')}</dt><dd>{seconds(item.firstText)}</dd></div>
  <div><dt>{tr('self.metric.total')}</dt><dd>{seconds(item.elapsed)}</dd></div>
  <div><dt>{tr('self.metric.speed')}</dt><dd>{item.firstText != null && item.usage?.output_tokens && item.elapsed > item.firstText ? Math.round(item.usage.output_tokens / (item.elapsed - item.firstText)) : '—'}{item.firstText != null && item.usage?.output_tokens && item.elapsed > item.firstText && <small>tok/s</small>}</dd></div>
  <div><dt>{tr('self.metric.tokens')}</dt><dd>{thousands(item.usage?.input_tokens)}<small>/</small>{thousands(item.usage?.output_tokens)}</dd></div>
  <div><dt>{tr('self.metric.echo')}</dt><dd className="text" title={tr('self.metric.echoTitle')}>{item.actualModel || '—'}</dd></div>
</dl>;
const ReqId = ({item, onCopyId}) => <span className="reqid">{tr('self.reqid')} <code>{item.requestId}</code><button type="button" className="text-button" onClick={() => onCopyId(item.requestId)}>{tr('self.action.copyId')}</button></span>;
// How a run that did not finish is named: the reason decides, not the place it stopped.
const cutLabel = item => item.failure?.code === 'INCOMPLETE_RESPONSE' ? 'self.result.incomplete' : item.failure?.code === 'REQUEST_TIMEOUT' ? 'self.result.budget' : 'self.result.cut';
const OUTCOME_LABEL = item => item.status === 'done' ? 'self.result.pass' : item.status === 'stopped' ? 'self.result.stopped' : item.status === 'cut' ? cutLabel(item) : item.status === 'failed' ? 'self.result.failed' : 'self.result.running';
const finalAnswerLine = text => String(text).match(/最终答案\s*[:：]\s*([^\n]*)/g)?.pop()?.replace(/^\s*最终答案\s*[:：]\s*/, '').trim() || '';

function Pane({item, compact, question, expected, actions}) {
  const head = (extra, chip) => <div className="result-head">
    <div><span className="result-title"><Cpu size={15} aria-hidden="true"/>{item.model}</span>
      <span className="result-meta">{item.keyLabel && <span>{item.keyLabel}</span>}<span>{item.endpoint}</span><span>{clock(item.startedAt)}</span></span></div>
    <span className="result-head-actions">{chip}{extra}</span>
  </div>;
  const name = tr('self.pane.of', {model: item.model});
  const copy = item.shown ? <button type="button" className="btn" onClick={() => actions.copy(item.shown)}><Copy size={15} aria-hidden="true"/>{tr(item.status === 'done' ? 'self.action.copy' : 'self.action.copyPartial')}</button> : null;
  const reqId = <ReqId item={item} onCopyId={actions.copyId}/>;
  if (item.status === 'running') return <section className={`pane${compact ? ' compact' : ''}`} aria-label={name} aria-busy="true">
    {head(<button type="button" className="btn btn-sm" data-stop onClick={actions.stop}><Square size={14} aria-hidden="true"/>{tr('self.action.stop')}</button>, <Chip status="running" live={seconds(item.elapsed)}>{tr('self.result.running')}</Chip>)}
    <div className="result-live"><span>{tr('self.live.firstText')}<b>{item.firstText == null ? '—' : seconds(item.firstText)}</b></span>
      <span>{tr('self.live.received')}<b>{thousands(item.shown.length)}</b></span><span>{tr('self.live.speed')}<b>{speed(item)}</b></span></div>
    <div className="answer" tabIndex={0}>{item.shown ? <Inline text={item.shown}/> : null}</div>
    {item.firstText == null && item.elapsed >= HINT_AFTER && <p className="run-hint"><Clock3 size={14} aria-hidden="true"/>{tr(item.elapsed >= SPIN_AFTER ? 'self.live.long' : 'self.live.thinking')}</p>}
  </section>;
  if (item.status === 'done') {
    const html = previewDocument(item.shown);
    return <section className={`pane${compact ? ' compact' : ''}`} aria-label={name}>
    {head(null, <Chip status="pass">{tr('self.result.pass')}</Chip>)}
    <Metrics item={item}/><Beat item={item}/>
    {question?.kind === 'candy' && <GradeBlock grade={item.inspect?.grade} note={item.inspectNote} expected={expected} text={item.shown}/>}
    {question?.kind === 'drawing' && <DrawingFacts item={item}/>}
    {question?.kind === 'custom' && question.reference && <ReferenceBlock reference={question.reference} text={item.shown}/>}
    {html
      ? <details className="answer-source"><summary><FileCode2 size={14} aria-hidden="true"/>{tr('self.action.source')}</summary><pre tabIndex={0}>{item.shown}</pre></details>
      : <Answer text={item.shown}/>}
    <div className="result-actions">{copy}
      <button type="button" className="btn" onClick={() => actions.download(item.model, item.shown)}><Download size={15} aria-hidden="true"/>{tr('self.action.download')}</button>
      {html && <button type="button" className="btn" data-preview onClick={() => actions.preview(item.model, html)}><Play size={15} aria-hidden="true"/>{tr('self.action.preview')}</button>}
      <span className="spacer"/>{reqId}
      <button type="button" className="btn btn-sm" data-again onClick={actions.retry}><RotateCcw size={14} aria-hidden="true"/>{tr('self.action.again')}</button></div>
  </section>;
  }
  if (item.status === 'stopped' || item.status === 'cut') {
    const stopped = item.status === 'stopped';
    return <section className={`pane${compact ? ' compact' : ''}`} aria-label={name}>
    {head(null, <Chip status={stopped ? 'stopped' : 'error'}>{tr(OUTCOME_LABEL(item))}</Chip>)}
    <p className="stopped-note">{stopped ? <Square size={14} aria-hidden="true"/> : <TriangleAlert size={14} aria-hidden="true"/>}{tr(stopped ? 'self.result.stoppedNote' : 'self.result.cutNote', {time: seconds(item.elapsed)})}</p>
    <Answer text={item.shown}/>
    <div className="result-actions"><button type="button" className="btn" data-retry onClick={actions.retry}><RotateCcw size={15} aria-hidden="true"/>{tr('self.action.retry')}</button>{copy}<span className="spacer"/>{reqId}</div>
  </section>;
  }
  const failure = item.failure || {};
  return <section className={`pane${compact ? ' compact' : ''}`} aria-label={name}>
    {head(null, <Chip status="error">{tr('self.result.failed')}</Chip>)}
    <div className="result-error" role="alert"><h3><TriangleAlert size={17} aria-hidden="true"/>{failure.titleKey ? tr(failure.titleKey, {status: failure.status}) : failure.message || tr('self.fail.network')}</h3>
      {failure.hintKey && <p>{tr(failure.hintKey, {status: failure.status})}</p>}
      {failure.detail && <p className="failure-detail">{failure.detail}</p>}
      {item.shown ? <Answer text={item.shown}/> : null}
      <p>{tr('self.result.retryHint')}</p></div>
    <div className="result-actions"><button type="button" className="btn" data-retry onClick={actions.retry}><RotateCcw size={15} aria-hidden="true"/>{tr('self.action.retry')}</button><span className="spacer"/>{reqId}</div>
  </section>;
}

function GradeBlock({grade, note, expected, text}) {
  const answered = finalAnswerLine(text);
  return <><div className="refcompare"><span>{tr('self.grade.standard')}</span><p>{expected ?? '—'}</p>
      {note ? <span className="muted">{tr(note === 'tooLarge' ? 'self.grade.tooLarge' : 'self.grade.unavailable')}</span> : grade ? <GradeChip grade={grade}/> : null}</div>
    <p className="run-hint"><Info size={14} aria-hidden="true"/>
      {answered ? tr('self.grade.answered', {answer: answered.slice(0, 40)}) + ' · ' : ''}{tr(grade?.status === 'unknown' ? 'self.grade.unreadable' : 'self.grade.noteCandy')}</p></>;
}
function DrawingFacts({item}) {
  const drawing = item.inspect?.drawing, html = item.inspect?.html;
  const completeKey = drawing?.expect === 'canvas' ? 'self.drawing.completeCanvas' : 'self.drawing.completeSvg';
  const incompleteKey = drawing?.expect === 'canvas' ? 'self.drawing.incompleteCanvas' : 'self.drawing.incompleteSvg';
  return <div className="drawing-facts">
    <div className="drawing-verdict"><Chip status={item.inspectNote || !drawing ? 'error' : drawing.complete ? 'pass' : 'error'}>{tr(item.inspectNote ? 'self.grade.unavailableShort' : drawing?.complete ? completeKey : incompleteKey)}</Chip>
      {html?.svg && !html?.document && <span className="muted">{tr('self.drawing.fragment')}</span>}</div>
    {drawing?.signals && <DrawingSignals signals={drawing.signals} compact/>}
    {item.inspectNote && <p className="run-hint"><Info size={14} aria-hidden="true"/>{tr(item.inspectNote === 'tooLarge' ? 'self.grade.tooLarge' : 'self.grade.unavailable')}</p>}
  </div>;
}
const normalizeAnswer = value => String(value ?? '').toLowerCase().replace(/[*`_#>]/g, '').replace(/^[“"「'《]|["”」'》]$/g, '').replace(/[。.!！，,；;]|\(.*?\)$|（.*?）$/g, '').replace(/\s+/g, ' ').trim();
function ReferenceBlock({reference, text}) {
  const answered = finalAnswerLine(text);
  const want = normalizeAnswer(reference), flat = normalizeAnswer(text);
  // Three readings, none of them a verdict: the final line says it, the text says it somewhere, or it does not.
  const [status, label] = answered && normalizeAnswer(answered) === want ? ['pass', 'self.grade.match']
    : !answered && want && flat.includes(want) ? ['pass', 'self.grade.appears']
    : ['fail', answered ? 'self.grade.differ' : 'self.grade.noFinal'];
  return <><div className="refcompare"><span>{tr('self.grade.reference')}</span><p>{reference}</p><Chip status={status}>{tr(label)}</Chip></div>
    {answered && <p className="run-hint"><Info size={14} aria-hidden="true"/>{tr('self.grade.answered', {answer: answered.slice(0, 40)})}</p>}
    <p className="run-hint">{tr('self.grade.noteCustom')}</p></>;
}

function Compare({items}) {
  const row = (name, values) => <tr><th scope="row">{name}</th>{values.map((value, index) => <td key={index}>{value}</td>)}</tr>;
  return <div className="compare"><table><caption className="sr-only">{tr('self.compare.title')}</caption>
    <thead><tr><th scope="row">{tr('self.compare.same')}</th>{items.map(item => <th key={item.id} scope="col">{item.keyLabel}<small>{item.model}</small></th>)}</tr></thead>
    <tbody>{row(tr('self.metric.firstText'), items.map(item => seconds(item.firstText)))}
      {row(tr('self.metric.total'), items.map(item => seconds(item.elapsed)))}
      {row(tr('self.metric.speed'), items.map(speed))}
      {row(tr('self.compare.outputTokens'), items.map(item => thousands(item.usage?.output_tokens)))}
      {row(tr('self.compare.conclusion'), items.map(item => tr(OUTCOME_LABEL(item))))}</tbody></table></div>;
}

function EmptyState({data, onBoard}) {
  const stats = data?.tier_stats, rate = stats?.overall?.rate;
  const tiers = (stats?.tiers || []).map(tier => ({label: data?.tier_labels?.[tier.tier] || tier.tier, rate: tier.rate}));
  return <div className="result-empty">
    <h2>{tr('self.empty.title')}</h2><p>{tr('self.empty.body')}</p>
    <ol className="steps">
      <li><b><Send size={14} aria-hidden="true"/>{tr('self.empty.step1')}</b>{tr('self.empty.step1Body')}</li>
      <li><b><Timer size={14} aria-hidden="true"/>{tr('self.empty.step2')}</b>{tr('self.empty.step2Body')}</li>
      <li><b><ListChecks size={14} aria-hidden="true"/>{tr('self.empty.step3')}</b>{tr('self.empty.step3Body')}</li>
    </ol>
    <div className="result-empty-more">
      {rate != null && <section className="official" aria-labelledby="official-title">
        <h3 id="official-title">{tr('self.empty.official')}</h3>
        <p className="official-rate"><b>{rate}%</b><span>{tr('self.empty.officialRate', {n: thousands(stats.overall.samples)})}</span></p>
        <ul className="official-tiers">{tiers.map(tier => <li key={tier.label}><span>{tier.label}</span><b>{tier.rate == null ? '—' : tier.rate + '%'}</b></li>)}</ul>
        <button type="button" className="text-button" onClick={onBoard}>{tr('self.empty.openBoard')}<Activity size={14} aria-hidden="true"/></button>
      </section>}
      <figure className="datapath" role="img" aria-labelledby="datapath-caption">
        <figcaption id="datapath-caption">{tr('self.empty.path')}</figcaption>
        <div className="dp-grid">
          <div className="dp-node" style={{gridArea: 'browser'}}><Monitor size={16} aria-hidden="true"/><b>{tr('self.empty.pathBrowser')}</b><span>{tr('self.empty.pathBrowserNote')}</span></div>
          <div className="dp-link" style={{gridArea: 'l1'}}><span>{tr('self.empty.pathLink')}</span><Route size={16} aria-hidden="true"/></div>
          <div className="dp-node" style={{gridArea: 'gateway'}}><Route size={16} aria-hidden="true"/><b>{tr('self.empty.pathGateway')}</b><span>{location.host}</span></div>
          <div className="dp-link" style={{gridArea: 'l2'}}><span>{tr('self.empty.pathForward')}</span><Route size={16} aria-hidden="true"/></div>
          <div className="dp-node" style={{gridArea: 'model'}}><Cpu size={16} aria-hidden="true"/><b>{tr('self.empty.pathModel')}</b><span>{tr('self.empty.pathModelNote')}</span></div>
          <div className="dp-bypass" style={{gridArea: 'bypass'}}><span>{tr('self.empty.pathNoKey')}</span><ChevronDown size={12} aria-hidden="true"/></div>
          <div className="dp-node ghost" style={{gridArea: 'server'}}><Server size={16} aria-hidden="true"/><b>{tr('self.empty.pathServer')}</b><span>{tr('self.empty.pathServerNote')}</span></div>
        </div>
      </figure>
    </div>
  </div>;
}

const HistoryRow = memo(function HistoryRow({entry, onRerun, onRemove}) {
  const verdict = entry.status === 'done' && entry.grade ? <GradeChip grade={entry.grade}/> : <Chip status={entry.status === 'done' ? 'pass' : 'error'}>{tr(OUTCOME_LABEL(entry))}</Chip>;
  return <tr>
    <td className="time">{short(entry.at)}</td>
    <td className="model">{entry.model}</td>
    <td>{tr(PROTOCOL_NAME[entry.protocol] || 'self.form.protocol.auto')}</td>
    <td><span className="history-q" title={entry.question}>{entry.title || entry.question}</span></td>
    <td>{verdict}</td>
    <td className="time">{seconds(entry.elapsed)}</td>
    <td><div className="row-actions">
      <button type="button" className="icon-button" title={tr('self.history.rerun')} aria-label={tr('self.history.rerun')} onClick={() => onRerun(entry)}><RotateCcw size={15}/></button>
      <button type="button" className="icon-button" title={tr('self.history.remove')} aria-label={tr('self.history.remove')} onClick={() => onRemove(entry.id)}><Trash2 size={15}/></button>
    </div></td>
  </tr>;
});

const blankTarget = (id, extra = {}) => ({id, key: '', keyCheck: '', loadedFor: null, models: [], modelsState: 'idle', model: '', showKey: false, ...extra});

/* ---------- the tab ---------- */
export default function SelfTest({data, onBoard, notify, hidden}) {
  const params = useMemo(() => (isStaticDemo() ? null : readEmbeddedParams()), []);
  const embedded = Boolean(params);
  const [panel, setPanel] = useState({state: params ? 'loading' : 'off', keys: [], message: ''});
  const [manual, setManual] = useState(false);
  // Inside the panel the keys come from the panel until the visitor chooses to paste one.
  const pickerMode = embedded && !manual;
  const serial = useRef(1);
  const [targets, setTargets] = useState(() => [blankTarget('t1')]);
  const [source, setSource] = useState('custom'), [question, setQuestion] = useState(''), [reference, setReference] = useState('');
  const [effort, setEffort] = useState('default'), [protocol, setProtocol] = useState('auto');
  const [errors, setErrors] = useState({});
  const [results, setResults] = useState([]), [running, setRunning] = useState(false);
  const [historyList, setHistoryList] = useState(readHistory);
  const [armed, setArmed] = useState(false), [preview, setPreview] = useState(null);
  const run = useRef(null), lastRun = useRef(null), resultPanel = useRef(null), form = useRef(null), live = useRef(null);
  const announce = useCallback(text => { if (live.current) live.current.textContent = text; }, []);
  const setError = useCallback((id, problem) => setErrors(current => ((current[id] || undefined) === problem ? current : {...current, [id]: problem})), []);
  const update = useCallback((id, patch) => setTargets(current => current.map(item => item.id === id ? {...item, ...patch} : item)), []);

  // The panel's own key list, read the way the image canvas reads it.
  useEffect(() => {
    if (!params) return undefined;
    const ctl = new AbortController();
    listPanelKeys(params.token, (path, init) => fetch(path, {...init, signal: ctl.signal}))
      .then(keys => { if (!ctl.signal.aborted) setPanel({state: 'ready', keys, message: ''}); },
            error => { if (!ctl.signal.aborted) setPanel({state: 'error', keys: [], message: keySourceMessage(error)}); });
    return () => ctl.abort();
  }, [params]);
  useEffect(() => {
    document.body.classList.toggle('embedded', embedded);
    return () => document.body.classList.remove('embedded');
  }, [embedded]);
  // With the picker in charge, every target follows a panel key.
  useEffect(() => {
    if (!pickerMode || panel.state !== 'ready' || !panel.keys.length) return;
    setTargets(current => current.map((item, index) => panel.keys.some(entry => entry.key === item.key) ? item
      : blankTarget(item.id, {key: panel.keys[index % panel.keys.length].key, keyCheck: panel.keys[index % panel.keys.length].key, model: item.model})));
  }, [pickerMode, panel]);
  // A key that was checked (on blur, or picked) is asked for the models it may call.
  const latest = useRef(targets);
  latest.current = targets;
  useEffect(() => {
    targets.forEach(target => {
      if (target.loadedFor === target.keyCheck) return;
      if (!looksLikeKey(target.keyCheck)) { update(target.id, {loadedFor: target.keyCheck, models: [], modelsState: 'idle'}); return; }
      // Asking is itself a state change, so this effect runs again while the answer is still on its way.
      if (target.modelsState === 'loading') return;
      const asked = target.keyCheck;
      const stillAsked = () => latest.current.find(item => item.id === target.id)?.keyCheck === asked;
      update(target.id, {modelsState: 'loading'});
      listModels(asked)
        .then(models => { if (stillAsked()) update(target.id, {loadedFor: asked, models, modelsState: 'ready'}); })
        .catch(error => { if (stillAsked()) update(target.id, {loadedFor: asked, models: [], modelsState: ['unauthorized', 'forbidden'].includes(error.kind) ? error.kind : 'error'}); });
    });
  }, [targets, update]);
  // Leaving for good (a language change remounts the app) ends a run; it never lingers unseen.
  useEffect(() => () => run.current?.abort(), []);

  // The published questions, with their live answer contracts. The board state carries both.
  const bank = useMemo(() => {
    const instructions = {...FALLBACK_INSTRUCTIONS, ...(data?.instructions || {})};
    const items = [];
    if (data?.prompts?.candy) items.push({id: 'candy', group: 'logic', kind: 'candy', title: tr('self.form.bank.candy'), prompt: data.prompts.candy, instructions: instructions.candy, promptId: 'original-candy'});
    for (const item of Array.isArray(data?.drawings) ? data.drawings : []) items.push({id: item.id, group: 'drawing', kind: 'drawing', title: item.title || item.short || item.id, prompt: item.prompt, instructions: instructions.drawing, promptId: item.id});
    return items;
  }, [data]);
  const customQuestion = useCallback((text, answer) => {
    const wantsFinal = Boolean(answer.trim());
    return {kind: 'custom', prompt: text.trim(), instructions: wantsFinal ? CUSTOM_INSTRUCTIONS.final : CUSTOM_INSTRUCTIONS.plain, reference: answer.trim(), title: text.trim().slice(0, 80)};
  }, []);
  const pickedQuestion = source === 'custom' ? null : bank.find(item => item.id === source) || null;
  const currentQuestion = () => source === 'custom' ? customQuestion(question, reference) : {...pickedQuestion, reference: ''};

  const keyProblem = target => {
    const key = normalizeKey(target.key);
    return !key ? tr('self.form.keyMissing') : looksLikeKey(key) ? undefined : tr('self.form.keyShort');
  };
  const labelOf = target => {
    const item = pickerMode ? panel.keys.find(entry => entry.key === target.key) : null;
    return item?.name ? item.name : 'Key …' + keyTail(target.key);
  };
  const validate = (list, asked) => {
    const problems = {};
    for (const target of list) {
      const problem = keyProblem(target);
      if (problem) problems[target.id + ':key'] = problem;
      if (!target.model.trim()) problems[target.id + ':model'] = tr(target.modelsState === 'loading' ? 'self.form.modelLoading' : 'self.form.modelMissing');
    }
    if (!asked?.prompt) problems[source === 'custom' ? 'question' : 'source'] = tr(source === 'custom' ? 'self.form.questionMissing' : 'self.form.bank.unavailable');
    return problems;
  };
  const historyEntry = (result, target, asked, options) => ({id: result.id, at: result.startedAt, kind: asked.kind, promptId: asked.promptId, question: String(asked.prompt).slice(0, LIMITS.question),
    title: asked.title || '', reference: asked.reference || '', model: result.model, keyTail: keyTail(target.key), keyLabel: labelOf(target), protocol: result.wire, effort: options.effort,
    status: result.status, firstData: result.firstData, firstText: result.firstText, elapsed: result.elapsed, usage: result.usage, actualModel: result.actualModel,
    requestId: result.requestId, answer: String(result.shown || '').slice(0, 60_000), grade: result.inspect?.grade || null});

  // One run = the same fresh question to every target at once. options carry what a rerun restores.
  const launch = useCallback((asked, list, options = {}) => {
    if (run.current) return;
    const problems = validate(list, asked), first = Object.keys(problems).find(id => problems[id]);
    if (first || !asked?.prompt) {
      setErrors(problems);
      (document.getElementById(first === 'source' ? 'f-source' : 'f-' + first))?.focus();
      return;
    }
    const settings = {protocol: options.protocol ?? protocol, effort: options.effort ?? effort};
    const controller = new AbortController();
    run.current = controller;
    lastRun.current = {asked, ids: list.map(target => target.id)};
    setRunning(true);
    setArmed(false);
    const batch = list.map(target => ({target, key: normalizeKey(target.key), model: target.model.trim(), label: labelOf(target)}));
    setResults(batch.map(item => ({id: item.target.id, status: 'running', model: item.model, keyLabel: item.label, endpoint: '', requestId: '', shown: '', startedAt: Date.now(), elapsed: 0, usage: {}})));
    announce(tr('self.live.started', {n: batch.length}));
    const box = resultPanel.current?.getBoundingClientRect();
    if (box && box.top > innerHeight - 120) resultPanel.current.scrollIntoView({block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
    let pending = batch.length;
    batch.forEach((item, index) => runSelfTest({key: item.key, model: item.model, protocol: settings.protocol, effort: settings.effort, question: asked, signal: controller.signal,
      onUpdate: snapshot => setResults(current => current.map((row, at) => at === index ? {...snapshot, keyLabel: item.label} : row))})
      .then(result => {
        setResults(current => current.map((row, at) => at === index ? {...result, keyLabel: item.label} : row));
        // A run the visitor stopped is their own doing and not worth a history line.
        if (result.status !== 'stopped') setHistoryList(list => appendHistory(historyEntry(result, item.target, asked, settings), list));
      })
      .finally(() => {
        if (--pending > 0) return;
        run.current = null;
        setRunning(false);
        if (!controller.signal.aborted) announce(tr('self.live.finished', {n: batch.length}));
      }));
  }, [protocol, effort, labelOf, announce, source]);

  const stop = useCallback(() => { run.current?.abort(); setRunning(false); announce(tr('self.live.stopped')); }, [announce]);
  const retry = useCallback(() => { if (lastRun.current) launch(lastRun.current.asked, targets.filter(target => lastRun.current.ids.includes(target.id))); }, [launch, targets]);
  const copy = useCallback(async (text, message) => {
    try { await navigator.clipboard.writeText(text); notify?.(message); return; }
    catch { /* the clipboard can be blocked; fall back to a selection */ }
    const area = document.createElement('textarea');
    area.value = text; area.setAttribute('readonly', ''); area.style.cssText = 'position:fixed;opacity:0';
    document.body.append(area); area.select();
    const ok = document.execCommand('copy'); area.remove();
    notify?.(ok ? message : tr('self.action.copyFailed'));
  }, [notify]);
  const actions = useMemo(() => ({
    stop, retry,
    copy: text => copy(text, tr('self.action.copied')),
    copyId: id => copy(id, tr('self.reqid.copied')),
    download: (model, text) => {
      const url = URL.createObjectURL(new Blob([text], {type: 'text/plain;charset=utf-8'}));
      const link = Object.assign(document.createElement('a'), {href: url, download: `selftest-${model}-${Date.now()}.txt`});
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    preview: (model, html) => setPreview({model, html}),
  }), [stop, retry, copy]);
  // Rerun fills the form with the recorded question, model, protocol and effort, then runs it.
  // The key itself was never stored: a panel key with the same tail is used when there is one.
  const rerun = useCallback(entry => {
    const asked = entry.kind === 'custom' ? customQuestion(entry.question, entry.reference || '')
      : {...bank.find(item => item.id === (entry.promptId === 'original-candy' ? 'candy' : entry.promptId)), reference: ''};
    if (!asked?.prompt) { notify?.(tr('self.form.bank.unavailable')); return; }
    const settings = {protocol: PROTOCOLS.includes(entry.protocol) ? entry.protocol : 'auto', effort: EFFORTS.includes(entry.effort) ? entry.effort : 'default'};
    setSource(entry.kind === 'custom' ? 'custom' : asked.id);
    setQuestion(entry.kind === 'custom' ? entry.question : '');
    setReference(entry.reference || '');
    setProtocol(settings.protocol);
    setEffort(settings.effort);
    setErrors({});
    const match = pickerMode ? panel.keys.find(item => keyTail(item.key) === entry.keyTail) : null;
    const key = match?.key || (!pickerMode ? targets[0]?.key.trim() || '' : '');
    const first = blankTarget('t1', {key, keyCheck: key, model: entry.model});
    setTargets([first]);
    launch(asked, [first], settings);
    form.current?.scrollIntoView({block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
  }, [bank, customQuestion, pickerMode, panel.keys, launch, notify, targets]);
  const clear = () => {
    if (!armed) { setArmed(true); return; }
    setArmed(false);
    setHistoryList(clearHistory());
    notify?.(tr('self.history.cleared'));
  };

  const first = targets[0];
  const wire = protocol === 'auto' ? autoProtocol(first.model) : protocol;
  const boardEfforts = [...new Set((data?.accounts || []).filter(account => account.model && account.model === first.model.trim()).map(account => account.effort).filter(Boolean))];
  const limit = LIMITS.question;
  // Models belong to the key that was checked: editing the key puts the list back to idle until it loses focus again.
  const setKey = (target, value) => {
    update(target.id, value.trim() === target.keyCheck ? {key: value} : {key: value, keyCheck: '', loadedFor: null, models: [], modelsState: 'idle'});
    if (looksLikeKey(value)) setError(target.id + ':key', undefined);
  };
  const commitKey = target => { update(target.id, {keyCheck: target.key.trim()}); setError(target.id + ':key', keyProblem(target)); };
  const pick = (target, key) => { update(target.id, {key, keyCheck: key, model: '', loadedFor: null, models: [], modelsState: 'idle'}); setError(target.id + ':key', undefined); };
  const addTarget = () => {
    const used = targets.map(target => target.key);
    const next = pickerMode ? panel.keys.find(item => !used.includes(item.key)) : null;
    setTargets(current => [...current, blankTarget('t' + ++serial.current, next ? {key: next.key, keyCheck: next.key, model: current[0].model} : {model: current[0].model})]);
  };
  const modelHelp = target => tr(target.modelsState === 'loading' ? 'self.form.modelLoading' : target.modelsState === 'unauthorized' ? 'self.keys.invalid' : target.modelsState === 'forbidden' ? 'self.keys.forbidden'
    : target.modelsState === 'error' ? 'self.form.modelError' : target.modelsState === 'ready' ? 'self.form.modelReady' : 'self.form.modelHelp',
    target.modelsState === 'ready' ? {n: target.models.length} : undefined);
  const helpKind = target => ['unauthorized', 'forbidden', 'error'].includes(target.modelsState) ? 'err' : target.modelsState === 'ready' ? 'ok' : target.modelsState === 'loading' ? 'busy' : '';

  const renderTarget = (target, index) => {
    const keyId = 'f-' + target.id + ':key', modelId = 'f-' + target.id + ':model';
    const usesPicker = pickerMode && panel.state !== 'error';
    const selected = panel.keys.find(item => item.key === target.key);
    const keyError = errors[target.id + ':key'];
    return <div className="target" key={target.id}>
      {index > 0 && <div className="target-head"><span className="target-label">{tr('self.form.targetLabel', {n: index + 1})}</span>
        <button type="button" className="icon-button" title={tr('self.form.removeTarget', {n: index + 1})} aria-label={tr('self.form.removeTarget', {n: index + 1})} disabled={running} onClick={() => setTargets(current => current.filter(item => item.id !== target.id))}><X size={15}/></button></div>}
      {usesPicker ? <div className="field">
        <label htmlFor={keyId}>{index ? tr('self.form.myKeyOf', {n: index + 1}) : tr('self.form.myKey')}</label>
        <div className="select-wrap"><select className="select" id={keyId} value={selected?.id ?? ''} disabled={running || panel.state !== 'ready'} aria-describedby={keyId + '-help'} aria-invalid={Boolean(keyError) || undefined} onChange={event => pick(target, panel.keys.find(item => String(item.id) === event.target.value)?.key || '')}>
          {panel.state !== 'ready' && <option value="">{tr(panel.state === 'loading' ? 'self.keys.panelLoading' : 'self.keys.panelFailed')}</option>}
          {panel.state === 'ready' && !panel.keys.length && <option value="">{tr('self.keys.panelEmpty')}</option>}
          {panel.keys.map(item => <option key={item.id} value={item.id}>{item.name || tr('self.keys.unnamed')} · {item.group || tr('self.keys.noGroup')} · …{keyTail(item.key)}</option>)}
        </select><ChevronDown size={14} aria-hidden="true"/></div>
        {keyError && <p className="field-error" role="alert"><CircleAlert size={13} aria-hidden="true"/><span>{keyError}</span></p>}
        <p className="help" id={keyId + '-help'}><span>{panel.state === 'ready' ? tr(panel.keys.length ? 'self.keys.panelReady' : 'self.keys.panelEmpty', {n: panel.keys.length}) : panel.state === 'error' ? panel.message : tr('self.keys.panelLoading')}</span>
          {index === 0 && <button type="button" className="text-button" onClick={() => setManual(true)}>{tr('self.form.pasteOther')}</button>}</p>
      </div> : <div className="field">
        <label htmlFor={keyId}>{index ? tr('self.form.keyOf', {n: index + 1}) : tr('self.form.key')}</label>
        <div className="key-wrap"><input className="input mono" id={keyId} type={target.showKey ? 'text' : 'password'} autoComplete="off" autoCapitalize="off" spellCheck="false" placeholder={tr('self.form.keyPlaceholder')} value={target.key} disabled={running} aria-invalid={Boolean(keyError) || undefined} aria-describedby={keyId + '-help'} onChange={event => setKey(target, event.target.value)} onBlur={() => commitKey(target)}/>
          <button type="button" className="eye" aria-label={tr(target.showKey ? 'self.form.hideKey' : 'self.form.showKey')} aria-pressed={target.showKey} disabled={running} onClick={() => update(target.id, {showKey: !target.showKey})}>{target.showKey ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div>
        {keyError && <p className="field-error" role="alert"><CircleAlert size={13} aria-hidden="true"/><span>{keyError}</span></p>}
        <p className="help" id={keyId + '-help'}>{embedded ? panel.state === 'error'
          ? <span className="err">{panel.message}</span>
          : <><span>{tr('self.form.manualNote')}</span><button type="button" className="text-button" onClick={() => setManual(false)}>{tr('self.form.backToPanel')}</button></> : tr('self.form.keyHelp')}</p>
      </div>}
      <div className="field-row">
        <div className="field"><label htmlFor={modelId}>{tr('self.form.model')}</label>
          <input className="input mono" id={modelId} list={modelId + '-list'} autoComplete="off" autoCapitalize="off" spellCheck="false" placeholder={tr(target.modelsState === 'ready' ? 'self.form.modelPlaceholderReady' : 'self.form.modelPlaceholder')} value={target.model} disabled={running || !looksLikeKey(target.key)} aria-invalid={Boolean(errors[target.id + ':model']) || undefined} aria-describedby={modelId + '-help'} onChange={event => { update(target.id, {model: event.target.value}); if (event.target.value.trim()) setError(target.id + ':model', undefined); }} onBlur={() => setError(target.id + ':model', target.model.trim() ? undefined : tr('self.form.modelMissing'))}/>
          <datalist id={modelId + '-list'}>{target.models.map(name => <option key={name} value={name}/>)}</datalist>
          {errors[target.id + ':model'] && <p className="field-error" role="alert"><CircleAlert size={13} aria-hidden="true"/><span>{errors[target.id + ':model']}</span></p>}
          <p className={`help ${helpKind(target)}`} id={modelId + '-help'}>{helpKind(target) === 'ok' && <CircleCheck size={13} aria-hidden="true"/>}{helpKind(target) === 'err' && <CircleAlert size={13} aria-hidden="true"/>}{helpKind(target) === 'busy' && <LoaderCircle size={13} className="spin" aria-hidden="true"/>}<span>{modelHelp(target)}</span></p></div>
        {index === 0 && <>
          <div className="field"><label htmlFor="f-protocol">{tr('self.form.protocol')}</label>
            <div className="select-wrap"><select className="select" id="f-protocol" value={protocol} disabled={running} aria-describedby="f-endpoint" onChange={event => setProtocol(event.target.value)}>{PROTOCOLS.map(name => <option key={name} value={name}>{tr(PROTOCOL_NAME[name])}</option>)}</select><ChevronDown size={14} aria-hidden="true"/></div></div></>}
      </div>
          {index === 0 && <div className="field"><span className="field-label" id="f-effort-label">{tr('self.form.effort')}</span>
            <div className="segmented effort-seg" role="radiogroup" aria-labelledby="f-effort-label" aria-describedby="f-effort-help">
              {EFFORTS.map(name => <label key={name}><input type="radio" name="effort" value={name} checked={effort === name} disabled={running} onChange={() => setEffort(name)}/><span>{name === 'default' ? tr('self.form.effortDefault') : name}</span></label>)}
            </div>
            <p className="help" id="f-effort-help">{boardEfforts.length ? tr('self.form.effortHelpBoard', {effort: boardEfforts.join(' / ').toUpperCase()}) : tr('self.form.effortHelp')}</p></div>}
    </div>;
  };

  return <section id="view-selftest" role="tabpanel" aria-labelledby="tab-selftest" hidden={hidden}>
    <p className="sr-only" role="status" aria-live="polite" ref={live}/>
    {isStaticDemo() ? <div className="connection-warning selftest-off" role="note"><TriangleAlert size={17}/>{tr('self.staticDemo')}</div> : <div className="bench">
      <form ref={form} className="bench-form" noValidate autoComplete="off" onSubmit={event => { event.preventDefault(); if (!running) launch(currentQuestion(), targets); }}>
        <div className="fieldgroup">
          <h2 className="group-title"><span className="step-no" aria-hidden="true">1</span>{tr('self.form.target')}</h2>
          {targets.map(renderTarget)}
          {targets.length < 3 && <button type="button" className="text-button add-target" disabled={running} onClick={addTarget}><Plus size={14} aria-hidden="true"/>{tr('self.form.addTarget')}</button>}
          <p className="endpoint" id="f-endpoint">{first.model.trim() ? tr(protocol === 'auto' ? 'self.form.endpoint.auto' : 'self.form.endpoint.set', {path: endpointLabel(wire, first.model.trim())}) : tr('self.form.endpoint.wait')}</p>
        </div>
        <div className="fieldgroup">
          <h2 className="group-title"><span className="step-no" aria-hidden="true">2</span>{tr('self.form.question')}</h2>
          <div className="field" id="f-source"><span className="field-label" id="source-label">{tr('self.form.source')}</span>
            <div className="segmented" role="radiogroup" aria-labelledby="source-label">
              <label><input type="radio" name="qsrc" value="custom" checked={source === 'custom'} onChange={() => setSource('custom')}/><span>{tr('self.form.source.custom')}</span></label>
              <label><input type="radio" name="qsrc" value="bank" checked={source !== 'custom'} disabled={!bank.length} onChange={() => setSource(bank[0]?.id || 'custom')}/><span>{tr('self.form.source.bank')}</span></label>
            </div>
            {!bank.length && <p className="help">{tr('self.form.bank.unavailable')}</p>}
            {source !== 'custom' && <div className="select-wrap bank-pick"><select className="select" aria-label={tr('self.form.bank.pick')} value={source} disabled={running} onChange={event => setSource(event.target.value)}>
              {['logic', 'drawing'].map(group => bank.some(item => item.group === group) && <optgroup key={group} label={tr(group === 'logic' ? 'self.form.bank.groupLogic' : 'self.form.bank.groupDrawing')}>{bank.filter(item => item.group === group).map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</optgroup>)}
            </select><ChevronDown size={14} aria-hidden="true"/></div>}
          </div>
          {source !== 'custom' && pickedQuestion ? <details className="bank-text"><summary>{tr('self.form.bank.show')}</summary><p className="prompt-text">{pickedQuestion.prompt}</p></details>
            : <div className="field"><label htmlFor="f-question">{tr('self.form.yourQuestion')}</label>
              <textarea className="input" id="f-question" rows={6} maxLength={limit} placeholder={tr('self.form.questionPlaceholder')} value={question} disabled={running || source !== 'custom'} aria-invalid={Boolean(errors.question) || undefined} aria-describedby="f-question-help" onChange={event => { setQuestion(event.target.value); if (event.target.value.trim()) setError('question', undefined); }}/>
              {errors.question && <p className="field-error" role="alert"><CircleAlert size={13} aria-hidden="true"/><span>{errors.question}</span></p>}
              <p className="help count" id="f-question-help">{tr('self.form.count', {n: question.length, max: limit})}</p></div>}
          {source === 'custom' && <div className="field"><label htmlFor="f-reference">{tr('self.form.reference')}</label>
            <input className="input" id="f-reference" autoComplete="off" maxLength={REFERENCE_LIMIT} placeholder={tr('self.form.referencePlaceholder')} value={reference} disabled={running} aria-describedby="f-reference-help" onChange={event => setReference(event.target.value)}/>
            <p className="help" id="f-reference-help">{tr('self.form.referenceHelp')}</p></div>}
        </div>
        <div className="bench-form-footer">
          <button className="btn btn-primary" type="submit" disabled={running}><Play size={15} aria-hidden="true"/>{tr(running ? 'self.form.running' : 'self.form.run')}</button>
          <p className="cost"><Coins size={14} aria-hidden="true"/><span>{tr('self.form.cost')}</span></p>
          <p className="privacy"><ShieldCheck size={15} aria-hidden="true"/><span>{tr('self.form.privacy')}</span></p>
        </div>
      </form>
      <div className="bench-side">
        <section className={`bench-result${results.length ? ' has-results' : ''}`} aria-label={tr('self.aria')} ref={resultPanel}>
          {results.length ? <>
            {results.length > 1 && <Compare items={results}/>}
            {results.length > 1
              ? <div className="result-panes" style={{'--panes': results.length}}>{results.map(item => <Pane key={item.id} item={item} compact question={lastRun.current?.asked} expected={data?.expected_answer} actions={actions}/>)}</div>
              : <Pane item={results[0]} question={lastRun.current?.asked} expected={data?.expected_answer} actions={actions}/>}
          </> : <EmptyState data={data} onBoard={onBoard}/>}
        </section>
        <section className="bench-history" aria-labelledby="history-title">
          <div className="history-head"><h2 id="history-title">{tr('self.history.title')}</h2><span>{tr('self.history.note')}</span>
            {historyList.length > 0 && <button type="button" className={`text-button danger${armed ? ' armed' : ''}`} aria-pressed={armed} onClick={clear}><Trash2 size={13} aria-hidden="true"/><span>{tr(armed ? 'self.history.confirm' : 'self.history.clear')}</span></button>}</div>
          {historyList.length ? <div className="table-scroll"><table className="history-table"><thead><tr>
              <th scope="col">{tr('self.col.time')}</th><th scope="col">{tr('self.col.model')}</th><th scope="col">{tr('self.col.protocol')}</th><th scope="col">{tr('self.col.question')}</th><th scope="col">{tr('self.col.result')}</th><th scope="col">{tr('self.col.elapsed')}</th><th scope="col"><span className="sr-only">{tr('self.col.actions')}</span></th></tr></thead>
              <tbody>{historyList.map(entry => <HistoryRow key={entry.id} entry={entry} onRerun={rerun} onRemove={id => setHistoryList(list => removeFromHistory(id, list))}/>)}</tbody></table></div>
            : <p className="history-empty"><FlaskConical size={16} aria-hidden="true"/>{tr('self.history.empty')}</p>}
        </section>
      </div>
    </div>}
    {preview && <PreviewDialog model={preview.model} html={preview.html} onClose={() => setPreview(null)}/>}
  </section>;
}
