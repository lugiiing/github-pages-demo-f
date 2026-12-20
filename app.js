import {beginActivity,showMessage,BACK_NAVIGATION_MESSAGE} from './ui_feedback.js';
import { fallbackLessonTemplate, renderLessonTemplate } from './lesson_template.js';
import { readContextForm, renderContextStage } from './context_stage.js';
import { renderProposalStage } from './proposal_stage.js';
import {feedbackWithAiReview} from './proposal_review.js';
import { SAMPLE_PLAN, SAMPLE_LAYOUT } from './sample_plan.js';
import { API_BASE_URL } from './config.js';
import {createContextAssistant} from './context_controller.js';
import {createLessonOpening} from './lesson_opening.js';
import {assertElementaryContext} from './elementary_scope.js';
import {renderCaseReferences} from './case_sources.js';
import {extractPlanBasics} from './plan_context.js';
import {renderPersonaSummary,hasSparsePersonaInformation,SPARSE_PERSONA_CONFIRMATION} from './persona_profile.js';
import {downloadFinalPdf} from './pdf_export.js';
import {newPersona,defaultStudentPersonas,ensurePersonaNames,toggleBehaviorText,hasChallengingPersona,ensureChallengingPersona} from './persona_identity.js';

const app = document.querySelector('#app');

const icons = {
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 6.5C9.3 4.9 5.8 4.8 3 6v13c2.8-1.2 6.3-1.1 9 .5 2.7-1.6 6.2-1.7 9-.5V6c-2.8-1.2-6.3-1.1-9 .5Z"/><path d="M12 6.5v13"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M13 2v7h7M8 13h8M8 17h8"/></svg>',
  upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5"/><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg>'
};

import {PERSONA_KEYWORDS as personaKeywords} from './persona_keywords.js';
import {buildLessonScenes,storeSceneScript} from './lesson_scenes.js';
import {renderSimulationBoard} from './simulation_view.js';
import {BIG_FIVE_LEVELS} from './persona_big_five.js';
import {emptyChecklist,renderChecklistPanel} from './checklist_stage.js';
import {pointFeedback,setPointFeedback,setAllFeedbackClear,collectTeacherFeedback,voiceButton,voiceStatus} from './feedback_form.js';
import {createFeedbackVoice} from './feedback_voice.js';
import {teacherReviewText} from './final_review.js';
import {formattedQuoteRange} from './plan_highlight.js';

const state = {
  stage: 1, file: null, filename: '', plan: '', formattedBefore: null, originalPdfUrl:'', planMode: 'formatted', view: 'before',
  context: { studentPersonas:defaultStudentPersonas() }, teacher: null, students: [],
  transcript: [], feedback: '', feedbackNotes: '', feedbackTranscript: '', summary: '', proposals: [], decisions: {}, final: null,
  discussions:{}, selectedProposalId:'', discussionDrafts:{}, pendingRevision:{},pendingRevisionReferences:{}, discussionBusy:false,proposalReviewFeedback:'',proposalReviewQuote:'',
  scenes:[],sceneIndex:0,sceneScripts:{},sceneMemories:{},targetStudentIds:[],chatMode:'',chatDraft:'',checklist:emptyChecklist(),
  demoSample:false,planBasics:{values:{},evidence:[]}
};

const playback = {
  playing: false, inFlight: false, pumping: false, controller: null,
  pendingDirection: '', manualRequested: false, speed: 1, lastTurnAt: 0,
  mode:'observe', guidance:'', intervention:null, targets:[]
};
const feedbackVoice=createFeedbackVoice({api,blobBase64,onError:toast,onChange:()=>{if(state.stage===4)rerenderPreservingScroll();},append:(target,result)=>{
  const join=(a,b)=>[a,b].filter(Boolean).join('\n\n');
  if(target==='general'){
    state.feedbackNotes=join(state.feedbackNotes,result.organized);state.feedbackTranscript=join(state.feedbackTranscript,result.transcript);
    state.checklist.allClear=false;
  }else{
    const entry=pointFeedback(state.checklist,target);
    setPointFeedback(state.checklist,target,{text:join(entry.text,result.organized),transcript:join(entry.transcript,result.transcript),noChanges:false});
  }
}});
const voice=feedbackVoice.state;
let accessCode = '';
const contextAssistant = createContextAssistant({api,getContext:()=>state.context,setContext:value=>{state.context={...value,studentPersonas:ensureChallengingPersona(value.studentPersonas)};},render:()=>{if(state.stage===2){rerenderPreservingScroll();const messages=document.querySelector('.context-messages');if(messages)messages.scrollTop=messages.scrollHeight;}},toast,blobBase64});
const speedSteps = [0.5, 0.8, 1.0, 1.2, 1.5];
const lessonOpening=createLessonOpening({api,getPayload:()=>({plan:state.plan,layout:state.formattedBefore,context:state.context,teacher:state.teacher,point:activePoint(),sceneScripts:state.sceneScripts}),onChange:()=>{
  if(state.stage!==3)return;
  const slot=document.querySelector('#lesson-opening-slot');if(slot)slot.innerHTML=lessonOpening.markup();updatePlaybackUi();
},onPause:()=>{playback.playing=false;updatePlaybackUi();},onComplete:script=>{
  if(state.stage!==3)return;
  const saved=storeSceneScript(state.scenes,activePoint().id,state.sceneScripts,script);
  state.sceneScripts=saved.scripts;
  for(const id of saved.invalidated)delete state.sceneMemories[id];
  state.transcript=state.transcript.filter(t=>!saved.invalidated.includes(t.sceneId)&&!(t.kind==='opening'&&t.sceneId===activePoint().id));
  state.transcript.push({speaker:'주교사',role:'teacher',kind:'opening',sceneId:activePoint().id,text:script,meta:'선택한 구간의 수업 대본'});
  if(playback.playing||playback.manualRequested)void pumpSimulation();
}});

const stageLabels = { 2: '수업 맥락', 3: '시뮬레이션', 4: '교사 피드백', 5: 'AI 제안 확인', 6: 'AI 융합수업 지도안 완성' };

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
}

function truncate(text, n = 66) { const s = String(text || ''); return s.length > n ? s.slice(0, n) + '…' : s; }

async function api(route, data = {}, signal) {
  const base = API_BASE_URL.replace(/\/$/, '');
  if (base.includes('YOUR-WORKER')) throw new Error('config.js에 배포한 Worker 주소를 먼저 입력해 주세요.');
  if (!accessCode || accessCode.length < 16) throw new Error('팀 접속 코드를 입력해 주세요.');
  const finish=route==='lesson-opening'||route==='simulate'?()=>{}:beginActivity();
  try {
  const response = await fetch(`${base}/api/${route}`, {
    method:route === 'health' ? 'GET' : 'POST', signal,
    headers:{ 'content-type':'application/json', 'x-demo-access-code':accessCode },
    ...(route === 'health' ? {} : { body:JSON.stringify(data) })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(String(result.error || `API 요청 실패 (HTTP ${response.status})`).replace(/Open\s*AI\b/gi,'AI')),{retryable:result.retryable===true||response.status>=500||response.status===429,issues:result.issues||[]});
  return result;
  } finally {finish();}
}

async function apiStream(route, data, onTurn, signal) {
  const base = API_BASE_URL.replace(/\/$/, '');
  // Student reactions use the inline status; never interrupt observation with an overlay.
  const finish=()=>{};
  try {
  const response = await fetch(`${base}/api/${route}`, {
    method:'POST', signal,
    headers:{ 'content-type':'application/json', 'x-demo-access-code':accessCode },
    body:JSON.stringify(data)
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || `시뮬레이션 요청 실패 (HTTP ${response.status})`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  while (true) {
    const { value, done } = await reader.read();
    pending += decoder.decode(value || new Uint8Array(), { stream:!done });
    const chunks = pending.split(/\r?\n\r?\n/);
    pending = chunks.pop() || '';
    for (const chunk of chunks) {
      const line = chunk.split(/\r?\n/).find(row => row.startsWith('data: '));
      if (!line) continue;
      const event = JSON.parse(line.slice(6));
      if (event.type === 'error') throw new Error(event.error || '시뮬레이션을 진행하지 못했습니다.');
      if (event.type === 'turn') await onTurn(event.turn);
      if (event.type === 'done') finish();
    }
    if (done) break;
  }
  } finally {finish();}
}

// 체험판에서는 어떤 입력이나 조작도 기록하지 않습니다.
function logEvent() { return Promise.resolve(); }
function quietLog() {}

function loading(title,detail='잠시만 기다려 주세요.') { return beginActivity(title,detail,true); }
function toast(message,isError=true) {showMessage(message,isError);}

function brand() {
  return `<header class="topbar"><a href="./" class="brand" data-action="home" aria-label="수업연구실 처음으로"><span class="brand-icon">${icons.book}</span>수업연구실</a><div class="topbar-right"><span class="key-pill ready"><span class="dot"></span>실제 AI · 저장 안 함</span>${state.stage > 1 ? '<button type="button" class="top-ghost" data-action="new">새 AI 융합수업 지도안 시작</button>' : ''}</div></header>`;
}

function renderIntro() {
  app.innerHTML = `<div class="app-shell">${brand()}<main class="intro"><div class="eyebrow">STATIC LESSON DESIGN DEMO</div><div class="intro-grid"><section><h1>수업 전에,<br><em>학생의 반응을</em><br>미리 만나보세요.</h1><p class="intro-copy">예시 AI 융합수업 지도안 또는 TXT·MD 문서로 학생 반응 탐색 흐름을 체험해 보세요. 교사의 수업 방식과 피드백을 반영해 AI 융합수업 지도안을 함께 다듬습니다.</p><div class="intro-chips"><span>교사 페르소나</span><span>다양한 학생 관점</span><span>수정 전후 비교</span></div></section><section class="upload-card"><div class="upload-card-head"><div><div class="step-kicker">STEP 01 · 시작하기</div><h2>AI 융합수업 지도안 초안 업로드</h2><p>가지고 있는 AI 융합수업 지도안에서 수업 탐색을 시작합니다.</p></div><div class="doc-icon">${icons.file}</div></div><div class="dropzone" id="dropzone"><div class="upload-graphic">${icons.upload}</div><strong>파일을 이곳에 끌어다 놓으세요</strong><small>PDF, Word(DOCX), TXT, MD · 최대 8MB</small><label class="file-label" for="file-input">파일 선택하기</label><input type="file" id="file-input" accept=".pdf,.docx,.txt,.md" hidden></div>${state.file ? `<div class="selected-file"><span>📄 ${esc(state.file.name)} · ${(state.file.size / 1024).toFixed(0)}KB</span><button type="button" data-action="remove-file">삭제</button></div>` : ''}<button type="button" class="primary next-step" data-action="upload" ${state.file ? '' : 'disabled'}>초안 업로드하고 계속하기 →</button><p class="upload-note">TXT·MD는 브라우저에서 읽습니다. PDF·DOCX는 내용을 분석하지 않고 예시 AI 융합수업 지도안으로 체험합니다. 입력 내용은 서버로 전송되지 않고 새로고침하면 사라집니다.</p></section></div><div class="flow-teaser"><article><span class="flow-no">01</span><div><b>맥락을 더하고</b><p>환경, 학생 특성, 교사의 수업 방식을 입력합니다.</p></div></article><article><span class="flow-no">02</span><div><b>반응을 탐색하고</b><p>원본의 수업 장면별로 가상 학생의 반응을 살펴봅니다.</p></div></article><article><span class="flow-no">03</span><div><b>AI 융합수업 지도안을 발전시킵니다</b><p>교사가 승인한 제안으로 수정본을 만듭니다.</p></div></article></div></main></div>`;
  document.querySelector('[data-action="upload"]').insertAdjacentHTML('afterend', '<button type="button" class="secondary demo-sample-button" data-action="sample">예시 AI 융합수업 지도안으로 바로 체험하기</button>');
  document.querySelector('.upload-card-head p').insertAdjacentHTML('afterend','<p class="aiedap-guide"><a href="https://www.aiedap.or.kr" target="_blank" rel="noopener noreferrer">https://www.aiedap.or.kr</a> &gt; 마이페이지 &gt; 나의 수업 보관함에 생성된 AI 융합수업 지도안 PDF 활용</p>');
  document.querySelector('.eyebrow').textContent = '초등교사를 위한 AI 수업연구실';
  document.querySelector('.intro-copy').textContent = '초등 AI 융합수업 지도안을 올리고 교사·학생 페르소나와 모의수업을 탐색해 보세요. 초등 교육과정과 우수 수업사례를 참고해 AI 융합수업 지도안을 함께 다듬습니다.';
  document.querySelector('.upload-note').textContent = 'PDF·DOCX·TXT·MD의 실제 내용을 AI가 분석합니다. 입력과 음성은 API 처리에 전송되지만 이 앱은 파일·대화·연구 로그를 저장하지 않습니다.';
  document.querySelector('[data-action="upload"]').insertAdjacentHTML('beforebegin', `<div class="demo-access-field"><label for="access-code">팀 접속 코드</label><input id="access-code" type="password" autocomplete="off" placeholder="팀원에게 받은 접속 코드를 입력하세요" value="${esc(accessCode)}"><small>접속 코드는 새로고침하면 사라집니다. AI API 키를 입력하지 마세요.</small></div>`);
  const zone = document.querySelector('#dropzone');
  zone.addEventListener('dragover', event => { event.preventDefault(); zone.classList.add('drag'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag'));
  zone.addEventListener('drop', event => { event.preventDefault(); zone.classList.remove('drag'); setFile(event.dataTransfer.files[0]); });
}

function setFile(file) {
  if (!file) return;
  const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  if (!['.pdf','.docx','.txt','.md'].includes(ext)) return toast('PDF, DOCX, TXT, MD 파일을 선택해 주세요.');
  if (file.size > 8 * 1024 * 1024) return toast('8MB 이하 파일을 선택해 주세요.');
  state.file = file;
  renderIntro();
}

function renderSteps() {
  return `<nav class="steps" aria-label="진행 단계">${Object.entries(stageLabels).map(([num,label]) => `<div class="step ${Number(num) === state.stage ? 'active' : Number(num) < state.stage ? 'done' : ''}"><span class="num">${Number(num) < state.stage ? '✓' : num}</span>${esc(label)}</div>`).join('')}</nav>`;
}

function stageContent() {
  if (state.stage === 2) return renderContextStage(state.context, personaKeywords, contextAssistant.state,state.planBasics);
  if (state.stage === 3) return simulationStage();
  if (state.stage === 4) return feedbackStage();
  if (state.stage === 5) return renderProposalStage(state);
  return finalStage();
}

function renderWorkspace() {
  if(state.stage===3){
    app.innerHTML=`<div class="app-shell">${brand()}<main class="workspace simulation-workspace"><div class="workspace-top"><div><h1 class="workspace-title">${esc(state.filename||'AI 융합수업 지도안')}</h1><p class="workspace-sub">STEP 03 · 선택한 수업 구간의 대본과 학생 반응을 살펴보세요.</p></div>${renderSteps()}</div>${simulationStage()}</main></div>`;
    updatePlaybackUi();return;
  }
  if(state.stage===2){
    app.innerHTML=`<div class="app-shell">${brand()}<main class="workspace context-workspace"><div class="workspace-top"><div><h1 class="workspace-title">${esc(state.filename||'AI 융합수업 지도안')}</h1><p class="workspace-sub">수업 맥락을 한 항목씩 확인해 주세요.</p></div>${renderSteps()}</div><section class="panel context-stage-panel" aria-label="진행 중인 단계">${stageContent()}</section></main></div>`;
    return;
  }
  app.innerHTML = `<div class="app-shell">${brand()}<main class="workspace"><div class="workspace-top"><div><h1 class="workspace-title">${esc(state.filename || 'AI 융합수업 지도안')}</h1><p class="workspace-sub">${state.demoSample ? '체험용 예시 AI 융합수업 지도안 · 업로드한 PDF·DOCX의 내용은 분석하지 않습니다.' : '입력한 TXT·MD 내용으로 화면 흐름을 체험합니다.'}</p></div>${renderSteps()}</div><div class="workspace-grid"><section class="panel plan-panel" aria-label="AI 융합수업 지도안 미리보기"><div class="panel-header"><div class="panel-titleline"><span class="panel-badge">${icons.file}</span><div><h2>${state.stage === 6 && state.view === 'after' ? '수정 후 AI 융합수업 지도안' : 'AI 융합수업 지도안 초안'}</h2><small>왼쪽 문서를 스크롤하며 내용을 확인하세요</small></div></div>${state.stage === 6 ? `<div class="plan-tabs"><button type="button" data-action="view-before" class="${state.view === 'before' ? 'active' : ''}">Before</button><button type="button" data-action="view-after" class="${state.view === 'after' ? 'active' : ''}">After</button></div>` : '<small>원본 문서</small>'}</div><div class="plan-body"><article class="paper"><div class="paper-top">LESSON PLAN · ${state.stage === 6 && state.view === 'after' ? 'AFTER' : 'BEFORE'}</div><h3>${esc(state.stage === 6 && state.view === 'after' ? (state.final?.title || '수정된 AI 융합수업 지도안') : (state.filename || 'AI 융합수업 지도안 초안'))}</h3><div class="paper-meta">${state.stage === 6 && state.view === 'after' ? '교사가 승인한 변경을 반영한 수정본' : '업로드한 문서의 텍스트'}</div><div class="plan-content" id="plan-content"></div></article></div></section><section class="panel stage-panel" aria-label="진행 중인 단계">${stageContent()}</section></div></main></div>`;
  document.querySelector('.workspace-sub').textContent = state.demoSample ? '예시 문서 · 실제 AI 에이전트로 진행 중입니다.' : '업로드한 문서의 실제 내용을 AI가 분석했습니다.';
  const showingAfter = state.stage === 6 && state.view === 'after';
  document.querySelector('.plan-panel .panel-header').insertAdjacentHTML('beforeend', `<div class="plan-view-controls"><button type="button" data-action="mode-formatted" class="${state.planMode === 'formatted' ? 'active' : ''}">정리된 보기</button><button type="button" data-action="mode-raw" class="${state.planMode === 'raw' ? 'active' : ''}">추출 텍스트</button>${state.originalPdfUrl && !showingAfter ? `<button type="button" data-action="mode-pdf" class="${state.planMode === 'pdf' ? 'active' : ''}">원본 PDF</button>` : ''}</div>`);
  const originalBadge = document.querySelector('.plan-panel .panel-header > small');
  if (originalBadge) originalBadge.textContent = 'AI 융합수업 지도안 보기';
  renderPlanText();
}

function normalizeWithMap(value) {
  const chars = [], map = [];
  for (let i = 0; i < value.length; i++) {
    const ch = /\s/.test(value[i]) ? ' ' : value[i];
    if (ch === ' ' && chars.at(-1) === ' ') continue;
    chars.push(ch); map.push(i);
  }
  return { text:chars.join(''), map };
}

function highlightRange(text, quote) {
  if (!quote) return null;
  const source = normalizeWithMap(text), target = normalizeWithMap(quote.trim()).text;
  let matchedLength = target.length;
  let index = source.text.indexOf(target);
  if (index < 0 && target.length > 18) {
    matchedLength = Math.min(18, target.length);
    index = source.text.indexOf(target.slice(0, matchedLength));
  }
  if (index < 0) return null;
  return [source.map[index], source.map[Math.min(index + matchedLength - 1, source.map.length - 1)] + 1];
}

function highlighted(value, quote, formatted = false) {
  const text = String(value || '');
  const range = formatted ? formattedQuoteRange(text, quote) : highlightRange(text, quote);
  return range ? `${esc(text.slice(0, range[0]))}<mark>${esc(text.slice(range[0], range[1]))}</mark>${esc(text.slice(range[1]))}` : esc(text);
}

function renderPlanText() {
  const node = document.querySelector('#plan-content');
  if (!node) return;
  const showingAfter = state.stage === 6 && state.view === 'after';
  const content = showingAfter ? (state.final?.revisedPlan || '') : state.plan;
  const title = showingAfter ? (state.final?.title || '수정된 AI 융합수업 지도안') : (state.filename || 'AI 융합수업 지도안 초안');
  const quote = !showingAfter ? state.stage===3?activePoint().quote:state.stage===4?state.checklist.quote:state.stage===5?state.proposalReviewQuote:'' : '';
  const layout = showingAfter ? state.final?.formatted : state.formattedBefore;
  const paper = document.querySelector('.paper');
  const paperTitle = document.querySelector('.paper h3');
  const paperMeta = document.querySelector('.paper-meta');
  paper.classList.remove('pdf-view');
  node.classList.remove('pdf-content');
  if (state.planMode === 'pdf' && !showingAfter && state.originalPdfUrl) {
    paper.classList.remove('template-view');
    paper.classList.add('pdf-view');
    node.classList.remove('raw-content');
    node.replaceChildren();
    const link = document.createElement('a');
    link.href = state.originalPdfUrl;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = '원본 PDF를 새 창에서 열기 ↗';
    const frame = document.createElement('iframe');
    frame.src = state.originalPdfUrl;
    frame.title = '업로드한 AI 융합수업 지도안 원본 PDF';
    node.classList.add('pdf-content');
    node.append(link, frame);
    return;
  }
  if (state.planMode === 'raw') {
    paper.classList.remove('template-view');
    paperTitle.textContent = title;
    paperMeta.textContent = showingAfter ? 'AI가 만든 수정본 텍스트' : '업로드한 문서의 추출 텍스트';
    node.classList.add('raw-content');
    node.textContent = '';
    const range = highlightRange(content, quote);
    if (range) {
      node.append(document.createTextNode(content.slice(0, range[0])));
      const mark = document.createElement('mark'); mark.textContent = content.slice(range[0], range[1]); node.append(mark);
      node.append(document.createTextNode(content.slice(range[1])));
      mark.scrollIntoView({ block:'center' });
    } else node.textContent = content;
    return;
  }
  paper.classList.add('template-view');
  node.classList.remove('raw-content');
  const display = layout?.identity ? layout : fallbackLessonTemplate(showingAfter ? (state.final?.corePlan || content) : content, showingAfter ? title : '');
  node.innerHTML = renderLessonTemplate(display, value => highlighted(value, quote, state.stage===4||state.stage===5), showingAfter ? {
    sessionExamples:state.final?.sessionExamples || [],
    executionGuide:state.final?.executionGuide || [],
    studentOpinions:state.final?.studentOpinions || []
  } : null);
  node.querySelector('mark')?.scrollIntoView({ block:'center' });
}

function turnMarkup(turn) {
  if(turn.role==='user')return `<div class="teacher-intervention"><strong>선생님의 개입 · ${turn.mode==='direct'?'직접 대화':'방향 제시'}</strong><div class="intervention-target">대상: ${esc(turn.targetNames?.join(' · ')||(turn.targetStudentIds?.length?state.students.filter(s=>turn.targetStudentIds.includes(s.id)).map(s=>s.name).join(' · '):'전체 학생'))}</div><p>${esc(turn.text)}</p></div>`;
  const student = state.students.find(item => item.id === turn.studentId);
  const keywordText = student?.personaKeyword || student?.learningPreference || student?.priorKnowledge || '다양한 관점';
  const keywords = keywordText.split(' · ').map(value => value.trim()).filter(Boolean);
  const tag = turn.role === 'student' ? `${keywords.slice(0, 3).map(value => `<span class="persona-tag">${esc(value)}</span>`).join('')}${keywords.length > 3 ? `<span class="persona-tag" title="${esc(keywordText)}">+${keywords.length - 3}</span>` : ''}` : `<span class="persona-tag">${esc(turn.subject ? turn.subject+' · 교과융합' : '주교사 · 나')}</span>`;
  const sources = turn.sources?.length ? `<details class="curriculum-sources"><summary>참고한 교육과정 ${turn.sources.length}개</summary>${turn.sources.map(s=>`<p><a href="./Rag/${encodeURIComponent(s.file)}#page=${Number(s.page)}" target="_blank" rel="noopener"><b>${esc(s.file)} · PDF ${Number(s.page)}쪽${s.ocr?' · 스캔 전사':''}</b></a><br>${esc(s.text)}</p>`).join('')}</details>` : '';
  return `<div class="turn ${esc(turn.role)}"><div class="avatar">${turn.role === 'teacher' ? 'T' : esc(String(turn.speaker || '?')[0])}</div><div class="turn-inner"><div class="turn-name">${esc(turn.speaker)} <span class="role-label">· ${turn.role === 'teacher' ? '교사' : '학생'}</span>${tag}${turn.role==='student'?`<button class="turn-profile" type="button" data-action="show-persona-profile" data-id="${esc(turn.studentId)}">프로필</button>`:''}</div><div class="bubble">${esc(turn.text)}</div><div class="signal">${turn.role === 'teacher' ? '수업 의도' : '관찰 신호'} · ${esc(turn.meta)}</div>${sources}</div></div>`;
}

function activePoint(){return state.scenes[state.sceneIndex]||{};}
function sceneTranscript(){return state.transcript.filter(t=>t.sceneId===activePoint().id);}
function studentTargets(){
  const seen=state.students;
  return seen.length?`<div class="target-students" aria-label="반응을 볼 학생 선택"><button type="button" data-target-student="all" aria-pressed="${!state.targetStudentIds.length}">전체 학생</button>${seen.map(s=>`<button type="button" data-target-student="${esc(s.id)}" aria-pressed="${state.targetStudentIds.includes(s.id)}">${esc(s.name)} <span>(${esc(truncate(s.personaKeyword||s.contextNote||'설정한 가상 학생',65))})</span></button>`).join('')}</div>`:'<p class="field-help">학생 반응이 나타나면 여기서 대화할 학생을 선택할 수 있습니다.</p>';
}
function showPersonaProfile(id){
  let index=state.context.studentPersonas.findIndex(p=>p.id===id);
  if(index<0)index=state.students.findIndex(s=>s.id===id);
  const persona=state.context.studentPersonas[index];if(!persona)return;
  const student=state.students[index];
  document.querySelector('.persona-profile-dialog')?.remove();
  const dialog=document.createElement('dialog');dialog.className='persona-profile-dialog';dialog.setAttribute('aria-labelledby','persona-profile-title');
  dialog.innerHTML=renderPersonaSummary(persona,index,state.stage===3?student?.simulationState:undefined);
  dialog.querySelector('[data-close-profile]').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('click',event=>{if(event.target===dialog){const r=dialog.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)dialog.close();}});
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});document.body.append(dialog);dialog.showModal();
}
function startScene(index,reset=false){
  if(!Number.isInteger(index)||!state.scenes[index])return;
  if(!reset&&activePoint().id)state.sceneMemories[activePoint().id]=state.students.map(s=>structuredClone(s.simulationState));
  stopPlayback(true);lessonOpening.reset();state.sceneIndex=index;state.targetStudentIds=[];
  state.chatMode='';state.chatDraft='';
  if(reset){state.transcript=[];state.sceneScripts={};state.sceneMemories={};}
  state.students.forEach((s,i)=>{s.simulationState=structuredClone(state.sceneMemories[activePoint().id]?.[i]||{knowledge:[],emotion:s.traits?.emotion||'',memory:''});});
  playback.lastTurnAt=0;playback.pendingDirection='';state.stage=3;playback.playing=true;
  const cached=state.sceneScripts[activePoint().id];
  if(cached)lessonOpening.restore(cached);
  render();
  if(cached)void pumpSimulation();else void lessonOpening.resume();
}
async function reviewChecklist(){
  const review=state.checklist;if(review.busy||review.result)return;
  review.busy=true;review.error='';if(state.stage===4)rerenderPreservingScroll();
  try{
    const result=await api('checklist-review',{plan:state.plan});
    if((!result.verification?.checked&&!result.verification?.thresholdReached)||!Array.isArray(result.findings)||result.findings.length>5)throw Error('검토 결과가 완전하지 않아 표시하지 않았습니다. 다시 시도해 주세요.');
    review.result=result;
  }catch(error){review.error=error.message;}
  finally{review.busy=false;if(state.checklist===review&&state.stage===4)rerenderPreservingScroll();}
}
function interventionControls() {
  const mode=state.chatMode;
  const descriptions={
    direct:'선택됨 · 직접 대화: 입력한 말을 선택한 가상 학생에게 전달합니다. 학생의 답변 뒤에는 선생님의 다음 입력을 기다립니다.',
    guide:'선택됨 · 방향 제시: 입력한 방향을 가상교사에게 전달합니다. 가상교사가 선택한 학생과 그 방향에 맞춰 대화를 이어갑니다.'
  };
  return `<div class="intervention-actions" role="group" aria-label="이번 메시지의 대화 방식">
    <button type="button" class="secondary intervention-mode" data-action="select-direct" aria-pressed="${mode==='direct'}">${mode==='direct'?'✓ 선택됨 · ':''}직접 가상학생이랑 대화하기</button>
    <button type="button" class="secondary intervention-mode" data-action="select-guide" aria-pressed="${mode==='guide'}">${mode==='guide'?'✓ 선택됨 · ':''}방향만 제시하기 <span>(가상교사-가상학생 대화 관찰)</span></button>
  </div><p id="intervention-mode-help" class="intervention-help ${mode?'selected':''}" role="status" aria-live="polite">${descriptions[mode]||'이번 메시지의 대화 방식을 선택해 주세요. 선택만으로는 전송되지 않습니다.'}</p>
  <div class="intervention-send-row"><span>메시지를 보낼 때마다 방식을 선택할 수 있습니다.</span><button type="button" class="primary" data-action="send-intervention" aria-describedby="intervention-mode-help" ${!mode||!state.chatDraft.trim()?'disabled':''}>${mode==='direct'?'학생에게 보내기':mode==='guide'?'방향 보내기':'메시지 보내기'} →</button></div>`;
}
function updateInterventionControls() {
  const slot=document.querySelector('#intervention-controls');
  if(slot)slot.innerHTML=interventionControls();
}
function simulationStage() {
  const controls=`<div class="chat-controls"><div class="speed-control"><label for="chat-speed">대화 속도 <output id="speed-value">${playback.speed.toFixed(1)}×</output></label><input type="range" id="chat-speed" min="0" max="4" step="1" value="${speedSteps.indexOf(playback.speed)}" aria-label="대화 속도"><div class="speed-ticks">${speedSteps.map(v=>`<span>${v.toFixed(1)}</span>`).join('')}</div></div><button type="button" class="play-control" data-action="toggle-play" aria-pressed="${playback.playing}">${playback.playing?'■ 정지':'▶ 재생'}</button></div>`;
  return renderSimulationBoard({scenes:state.scenes,sceneIndex:state.sceneIndex,plan:state.plan,layout:state.formattedBefore,script:lessonOpening.markup(),turns:sceneTranscript().filter(t=>t.kind!=='opening').map(turnMarkup).join(''),controls,targets:studentTargets(),intervention:interventionControls(),draft:state.chatDraft});
}

function feedbackStage() {
  return `<div class="stage-scroll"><div class="stage-overline">STEP 04 · TEACHER FEEDBACK</div><h2 class="stage-heading">교사의 판단을 남겨주세요</h2><p class="stage-desc">점검 항목마다 글이나 음성으로 의견을 남겨주세요. 음성은 말한 내용을 정리해 해당 항목의 입력창에 넣으며, 직접 수정할 수 있습니다.</p>${renderChecklistPanel(state.checklist,voice)}
  <section class="additional-feedback"><div class="voice-card-head"><div><h3>그 밖의 추가 의견 · 선택</h3><p>시뮬레이션에서 관찰한 반응이나 다른 수정 의견을 남겨주세요.</p></div>${voiceButton(voice,'general')}</div>${voiceStatus(voice,'general')}
  ${state.feedbackTranscript?`<details class="transcript-review"><summary>추가 의견의 음성 전사 원문</summary><p>${esc(state.feedbackTranscript)}</p></details>`:''}
  <div class="field"><label for="feedback">추가 의견 · 직접 수정 가능</label><textarea id="feedback" class="feedback-area" maxlength="2000" placeholder="항목별 의견 외에 유지하거나 바꾸고 싶은 부분을 자유롭게 적어주세요.">${esc(state.feedbackNotes)}</textarea></div></section>
  <label class="feedback-all-clear"><input type="checkbox" id="feedback-all-clear" ${state.checklist.allClear?'checked':''} ${feedbackVoice.busy||state.checklist.busy?'disabled':''}><span>전 항목 추가확인필요내역 없음<small>체크하면 비어 있는 항목을 「수정사항 없음」으로 표시합니다. 이미 작성한 의견은 그대로 반영됩니다.</small></span></label>
  </div><div class="panel-footer"><button class="text-button" type="button" data-action="back-simulation">← 학생 반응 다시 보기</button><button class="primary next-step" type="button" data-action="make-proposals" ${feedbackVoice.busy||state.checklist.busy?'disabled':''}>AI 수정안 확인하기 →</button></div>`;
}

function finalStage() {
  const changes = state.final?.changeLog || [];
  return `<div class="stage-scroll"><div class="stage-overline">STEP 06 · COMPLETE</div><h2 class="stage-heading">AI 융합수업 지도안이 완성됐어요</h2><p class="stage-desc">왼쪽 After에서 차시별 소개 사례, 수업 실행 상세 (추천 예시), 학생들의 예상 의견을 확인하세요. Before와 오가며 비교하거나 수정본을 내려받을 수 있습니다.</p><div class="complete-banner"><span class="big-check">✓</span><div><h3>수정본 생성 완료</h3><p>차시별 사례와 수업 실행 상세의 추천 예시를 확인해 보세요.</p></div></div><div class="form-section"><h3><span class="section-number">✓</span> 이번에 반영한 변경</h3>${changes.length ? `<ol class="change-list">${changes.map(c => `<li>${esc(c)}</li>`).join('')}</ol>` : '<p class="empty-note">반영된 변경이 없습니다. 왼쪽 탭에서 원본을 확인할 수 있습니다.</p>'}</div>${state.final?.validation?.checked?`<details class="final-validation"><summary>✓ 요청 반영 검토 완료 · ${state.final.validation.checks.length}개 항목</summary>${state.final.validation.checks.map(c=>`<p><b>${esc(c.text)}</b><br>${esc(c.evidenceQuote||teacherReviewText(c.reason))}</p>`).join('')}<p>누락 수정 ${state.final.validation.repairCount}회</p></details>`:''}${renderCaseReferences(state.final?.caseReferences,'수정에 참고한 초등 우수 수업사례')}</div><div class="panel-footer"><button class="text-button" type="button" data-action="back-proposals">← 제안 다시 확인</button><button class="primary" type="button" data-action="download">최종 수정본 PDF 다운로드 ↓</button></div>`;
}

function render() { state.stage === 1 ? renderIntro() : renderWorkspace(); }

function rerenderPreservingScroll(scrollDiscussionToBottom = false) {
  const planTop = document.querySelector('.plan-body')?.scrollTop || 0;
  const stageTop = document.querySelector('.stage-scroll')?.scrollTop || 0;
  const discussionTop = document.querySelector('.discussion-messages')?.scrollTop || 0;
  render();
  const planBody = document.querySelector('.plan-body');
  const stageBody = document.querySelector('.stage-scroll');
  const discussionBody = document.querySelector('.discussion-messages');
  if (planBody) planBody.scrollTop = planTop;
  if (stageBody) stageBody.scrollTop = stageTop;
  if (discussionBody) discussionBody.scrollTop = scrollDiscussionToBottom ? discussionBody.scrollHeight : discussionTop;
}

function blobBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('파일을 읽지 못했습니다.'));
    reader.readAsDataURL(blob);
  });
}

async function upload() {
  accessCode = document.querySelector('#access-code')?.value.trim() || accessCode;
  const stop = loading('AI 융합수업 지도안을 읽고 있어요', '실제 문서를 AI로 분석합니다');
  try {
    await api('health');
    const result = state.file
      ? await api('upload', { name:state.file.name, base64:await blobBase64(state.file) })
      : { name:'체험용 예시 AI 융합수업 지도안', text:SAMPLE_PLAN, formatted:structuredClone(SAMPLE_LAYOUT), demoSample:true };
    state.filename = result.name;
    state.plan = result.text;
    state.formattedBefore = result.formatted;
    state.planBasics=extractPlanBasics(result.text,result.formatted);
    for(const [field,value] of Object.entries(state.planBasics.values))if(!state.context[field])state.context[field]=value;
    state.demoSample = !state.file;
    if (state.originalPdfUrl) URL.revokeObjectURL(state.originalPdfUrl);
    state.originalPdfUrl = state.file?.name.toLowerCase().endsWith('.pdf') ? URL.createObjectURL(state.file) : '';
    state.stage = 2;
    render();
    if (state.demoSample) toast('예시 AI 융합수업 지도안으로 시작했습니다. 이후의 페르소나·대화·제안은 실제 AI가 만듭니다.', false);
    else if (result.groundingRemoved) toast('원문에서 확인되지 않은 정리 문구는 초안 표에서 제외했습니다. 추출 텍스트와 비교해 주세요.', false);
  } catch (error) { toast(error.message); }
  finally { stop(); }
}

async function submitContext(form) {
  if (contextAssistant.state.busy || contextAssistant.state.recording) return toast('맥락 정리를 마친 뒤 진행해 주세요.');
  if (!contextAssistant.state.reviewed) return toast('전체 입력 내용을 확인하고 검토 완료를 표시해 주세요.');
  const values = readContextForm(form,state.context);
  values.studentPersonas=ensureChallengingPersona(values.studentPersonas);
  // Missing context stays unspecified; it does not block the teacher's progress.
  try{assertElementaryContext(values);}catch(error){return toast(error.message);}
  state.context = values;
  if(hasSparsePersonaInformation(values)&&!confirm(SPARSE_PERSONA_CONFIRMATION))return;
  const stop = loading('입력한 교사·학생 설정을 불러오고 있어요', '확인한 설정으로 원본의 첫 수업 장면을 준비합니다.');
  try {
    await logEvent('context_submitted', { context:values });
    const setup = await api('setup', { plan:state.plan, context:state.context });
    state.teacher = setup.teacher; state.students = setup.students;
    state.scenes=buildLessonScenes(state.plan,state.formattedBefore);
    if(!state.scenes.length)throw Error('원본에서 수업 장면을 찾지 못했습니다. 문서 내용을 확인해 주세요.');
    state.checklist=emptyChecklist();startScene(0,true);
  } catch (error) { toast(error.message); }
  finally { stop(); }
}

function updatePlaybackUi() {
  if (state.stage !== 3) return;
  const button = document.querySelector('.play-control');
  if (button) {
    button.textContent = playback.playing || playback.inFlight ? '■ 정지' : playback.mode==='direct'?'▶ 관찰 재생':'▶ 재생';
    button.classList.toggle('playing', playback.playing||playback.inFlight);
    button.setAttribute('aria-pressed', String(playback.playing||playback.inFlight));
  }
  const status = document.querySelector('#simulation-status');
  if (status) status.textContent = !lessonOpening.state.completed ? (lessonOpening.state.phase==='preparing'?'선택한 구간의 수업 대본을 준비 중입니다':lessonOpening.state.error?'대본 준비를 다시 시도해 주세요':'대본 준비를 재개하려면 재생을 눌러주세요') : playback.inFlight ? '학생의 반응을 만들고 대화 문맥을 확인하고 있습니다…' : playback.manualRequested?'선택한 학생의 반응을 준비합니다' : playback.playing ? (playback.mode==='guide'?'제시한 방향으로 대화가 이어집니다':'학생 대화를 관찰하고 있습니다') : playback.mode==='direct'?'직접 대화 · 선생님의 다음 입력을 기다립니다':'일시정지 상태입니다';
  const next = document.querySelector('[data-action="next-scene"]');
  if (next) next.disabled = state.sceneIndex>=state.scenes.length-1;
}

function appendTurn(turn) {
  turn.sceneId=activePoint().id;state.transcript.push(turn);
  const targets=document.querySelector('#student-targets');if(targets)targets.innerHTML=studentTargets();
  if(turn.role==='student'&&turn.simulationState){const student=state.students.find(s=>s.id===turn.studentId);if(student)student.simulationState=turn.simulationState;}
  quietLog('simulation_turn', { pointId:activePoint().id, turn });
  const list = document.querySelector('.transcript');
  const scroll = list;
  if (!list) return;
  list.querySelector('.dialogue-placeholder')?.remove();
  const nearBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 260;
  list.insertAdjacentHTML('beforeend', turnMarkup(turn));
  const firstReaction=turn.role==='student'&&sceneTranscript().filter(t=>t.role==='student').length===1;
  if (nearBottom||firstReaction) list.lastElementChild?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function waitForPace(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('중단됨', 'AbortError'));
    const onAbort = () => { clearTimeout(timer); reject(new DOMException('중단됨', 'AbortError')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function runSimulationCycle(direction = '') {
  const controller = new AbortController(),sceneId=activePoint().id;let emitted=0;
  playback.controller = controller;
  playback.inFlight = true;
  updatePlaybackUi();
  try {
    await apiStream('simulate-stream', {
      plan:state.plan, context:state.context, teacher:state.teacher,
      students:state.students,point:activePoint(),targetStudentIds:[...playback.targets],
      transcript:sceneTranscript().filter(t=>t.kind!=='opening').slice(-36),direction,
      interactionMode:playback.mode,intervention:playback.intervention,
      questionHistory:sceneTranscript().filter(t=>t.kind!=='opening'&&(t.role!=='user'||t.mode==='direct')).flatMap(t=>t.text.match(/[^.!?\n]*[?？]/g)||[]).slice(-160),
      opening:{script:lessonOpening.state.script,completed:lessonOpening.state.completed}
    }, async turn => {
      const remaining = playback.lastTurnAt ? Math.max(0, 1100 / playback.speed - (Date.now() - playback.lastTurnAt)) : 0;
      await waitForPace(remaining, controller.signal);
      if (controller.signal.aborted || state.stage !== 3||activePoint().id!==sceneId) return;
      emitted++;
      appendTurn(turn);
      playback.lastTurnAt = Date.now();
    }, controller.signal);
    if(!emitted&&!controller.signal.aborted&&activePoint().id===sceneId){playback.playing=false;playback.manualRequested=false;toast('새로 보탤 반응이 없어 멈췄습니다. 학생에게 개입하거나 다음 장면을 살펴보세요.',false);}
  } catch (error) {
    if (!controller.signal.aborted) {
      playback.playing = false;
      playback.manualRequested = false;
      toast(error.message || 'AI 시뮬레이션을 진행하지 못했습니다.');
    }
  } finally {
    if (playback.controller === controller){playback.controller=null;playback.inFlight=false;}
    updatePlaybackUi();
  }
}
async function pumpSimulation() {
  if (playback.pumping || !lessonOpening.state.completed) return;
  playback.pumping = true;const sceneId=activePoint().id;
  try {
    while (state.stage === 3 && activePoint().id===sceneId&&lessonOpening.state.completed&&(playback.playing || playback.manualRequested)) {
      const direction = playback.pendingDirection || (playback.mode==='guide'?playback.guidance:'');
      playback.pendingDirection = '';
      playback.manualRequested = false;
      updatePlaybackUi();
      await runSimulationCycle(direction);
      if (playback.playing && state.stage === 3) await new Promise(resolve => setTimeout(resolve, 450));
    }
  } finally {
    playback.pumping = false;
    if (state.stage === 3 && (playback.playing || playback.manualRequested)) queueMicrotask(pumpSimulation);
  }
}

function stopPlayback(clearDirection = false) {
  playback.playing = false;
  playback.manualRequested = false;
  playback.pendingDirection='';
  if (clearDirection) {playback.mode='observe';playback.guidance='';playback.intervention=null;playback.targets=[];}
  playback.controller?.abort();playback.controller=null;playback.inFlight=false;
  lessonOpening.pause();
  updatePlaybackUi();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden && playback.playing) stopPlayback();
});

function startPlayback() {
  if (state.stage !== 3) return;
  if(playback.mode==='direct'){playback.mode='observe';playback.intervention=null;playback.guidance='';}
  playback.targets=[...state.targetStudentIds];
  playback.playing = true;
  updatePlaybackUi();
  if(!lessonOpening.state.completed)void lessonOpening.resume();else void pumpSimulation();
}

function sendDirection() {
  const mode=state.chatMode;
  if(mode!=='direct'&&mode!=='guide')return toast('이번 메시지의 대화 방식을 먼저 선택해 주세요.',false);
  const input = document.querySelector('#direction');
  const direction = input?.value.trim();
  if (!direction) return;
  quietLog('master_chat_submitted', { direction, pointId:activePoint().id, playing:playback.playing });
  stopPlayback();
  const targetStudentIds=[...state.targetStudentIds];
  const intervention={id:crypto.randomUUID(),mode,text:direction,targetStudentIds,targetNames:state.students.filter(s=>!targetStudentIds.length||targetStudentIds.includes(s.id)).map(s=>s.name)};
  playback.mode=mode;playback.intervention=intervention;playback.targets=targetStudentIds;
  playback.pendingDirection=direction;playback.guidance=mode==='guide'?direction:'';
  playback.playing=mode==='guide';playback.manualRequested=true;playback.lastTurnAt=0;
  appendTurn({speaker:'선생님',role:'user',kind:'intervention',...intervention});
  input.value = '';
  state.chatDraft='';state.chatMode='';updateInterventionControls();
  updatePlaybackUi();
  if(lessonOpening.state.completed)void pumpSimulation();
  else void lessonOpening.resume();
}

async function makeProposals() {
  if (feedbackVoice.busy) return toast('음성 정리가 끝난 뒤 수정안을 확인해 주세요.');
  const collected=collectTeacherFeedback(state.checklist,state.feedbackNotes);
  state.feedback=collected.text;
  if (!state.feedback) return toast('항목별 의견을 남기거나 「수정사항 없음」 또는 마지막 확인란을 선택해 주세요.');
  const stop = loading('AI 수정 제안을 준비하고 있어요', '교사 피드백과 시뮬레이션을 검토합니다.');
  try {
    await logEvent('feedback_submitted', { feedback:state.feedback, pointId:activePoint().id, transcriptLength:state.transcript.length });
    const result = await api('feedback', { plan:state.plan, context:state.context, teacher:state.teacher, point:activePoint(), transcript:state.transcript.slice(-60),checklistReview:state.checklist.result?.findings,feedback:state.feedback,noChangesOnly:collected.noChangesOnly });
    state.summary = result.summary; state.proposals = result.proposals; state.decisions = {};
    state.discussions = {}; state.discussionDrafts = {}; state.pendingRevision = {}; state.pendingRevisionReferences = {}; state.selectedProposalId = state.proposals[0]?.id || '';
    for (const p of state.proposals) state.decisions[p.id] = { status:'hold', text:p.revision };
    state.stage = 5; render();
  } catch (error) { toast(error.message); }
  finally { stop(); }
}

async function sendDiscussion() {
  if (state.stage !== 5 || state.discussionBusy) return;
  const id = state.selectedProposalId || state.proposals[0]?.id;
  const proposal = state.proposals.find(item => item.id === id);
  const question = (document.querySelector('#proposal-question')?.value || '').trim();
  if (!proposal || question.length < 2) return toast('선택한 제안에 대한 질문을 적어 주세요.');
  const history = (state.discussions[id] || []).slice(-12);
  state.discussions[id] = [...(state.discussions[id] || []), { role:'teacher', text:question }];
  state.discussionDrafts[id] = '';
  state.discussionBusy = true;
  quietLog('proposal_discussion_question', { proposalId:id, question });
  rerenderPreservingScroll(true);
  try {
    const answer = await api('proposal-discuss', {
      plan:state.plan, context:state.context, teacher:state.teacher,
      point:activePoint(), checklistReview:state.checklist.result?.findings, feedback:state.feedback,
      proposal, history, question
    });
    state.discussions[id].push({ role:'assistant', text:answer.reply,caseReferences:answer.caseReferences||[] });
    if (answer.hasRevision && answer.candidateRevision?.trim() && answer.candidateRevision.trim() !== proposal.revision.trim()) {
      state.pendingRevision[id] = answer.candidateRevision.trim();
      state.pendingRevisionReferences[id]=answer.caseReferences||[];
    }
    quietLog('proposal_discussion_answer', { proposalId:id, reply:answer.reply, candidateRevision:state.pendingRevision[id] || '' });
  } catch (error) { toast(error.message); }
  finally { state.discussionBusy = false; rerenderPreservingScroll(true); }
}

function applyDiscussionRevision() {
  const id = state.selectedProposalId;
  const revision = state.pendingRevision[id];
  const proposal = state.proposals.find(item => item.id === id);
  if (!revision || !proposal) return;
  proposal.revision = revision;
  proposal.caseReferences=[...(state.pendingRevisionReferences[id]||[]),...(proposal.caseReferences||[])].filter((r,i,a)=>a.findIndex(s=>s.sourceId===r.sourceId)===i);
  if (state.decisions[id]) state.decisions[id].text = revision;
  delete state.pendingRevision[id];
  delete state.pendingRevisionReferences[id];
  quietLog('proposal_discussion_revision_applied', { proposalId:id, revision });
  rerenderPreservingScroll(true);
  toast('수정 제안에 반영했습니다. 최종 AI 융합수업 지도안에 포함하려면 「반영」을 선택해 주세요.', false);
}

async function makeFinal() {
  const pendingId = Object.keys(state.pendingRevision).find(id => state.pendingRevision[id]);
  if (pendingId) {
    state.selectedProposalId = pendingId;
    rerenderPreservingScroll(true);
    return toast('토론에서 나온 변경안을 제안에 반영할지 먼저 선택해 주세요.');
  }
  const approved = state.proposals.flatMap(p => {
    const d = state.decisions[p.id];
    return d?.status === 'apply' || d?.status === 'revise' ? [{ title:p.title, revision:d.status === 'revise' ? d.text : p.revision,caseReferences:p.caseReferences||[] }] : [];
  });
  if (approved.some(p => !p.revision?.trim())) return toast('수정 후 반영할 내용을 입력해 주세요.');
  const stop = loading('AI 융합수업 지도안을 수정하고 있어요', '승인 내용과 교사 요청의 누락을 검증하고, 필요한 부분을 수정합니다.');
  try {
    const feedback=feedbackWithAiReview(state);
    await logEvent('final_requested', { approved, feedback });
    state.final = await api('final', { plan:state.plan, layout:state.formattedBefore, context:state.context, teacher:state.teacher, students:state.students, transcript:state.transcript,checklistReview:state.checklist.result?.findings,feedback,approved });
    await logEvent('final_generated', { title:state.final.title, revisedPlan:state.final.revisedPlan, changeLog:state.final.changeLog, sessionExamples:state.final.sessionExamples, studentOpinions:state.final.studentOpinions });
    state.view = 'after'; state.stage = 6; render();
  } catch (error) { toast(error.message); }
  finally { stop(); }
}

let pdfDownloading=false;
async function download() {
  if (!state.final||pdfDownloading) return;
  pdfDownloading=true;const stop=loading('PDF를 만들고 있어요','한글 글꼴과 표를 정리하고 있습니다. 잠시만 기다려 주세요.');
  try{await downloadFinalPdf(state.final,state.filename);toast('최종 수정본 PDF 다운로드를 시작했습니다.',false);}
  catch(error){toast(error.message||'PDF를 만들지 못했습니다. 다시 시도해 주세요.');}
  finally{pdfDownloading=false;stop();}
}

function selectBigFiveSlider(input){
  if(!input.matches('input[type="range"][data-big-five]'))return;
  input.dataset.assigned='true';
  const value=Number(input.value),label=`${value}점 · ${BIG_FIVE_LEVELS[value-1]}`;
  input.setAttribute('aria-valuetext',label);
  input.closest('.big-five-row').querySelector('output').textContent=label;
}
function invalidateContextReview(){
  contextAssistant.state.reviewed=false;
  const checkbox=document.querySelector('#context-reviewed');if(checkbox)checkbox.checked=false;
  const button=document.querySelector('button[form="context-form"]');if(button)button.disabled=true;
}

app.addEventListener('change', event => {
  if(event.target.hasAttribute('data-point-no-changes')){setPointFeedback(state.checklist,event.target.dataset.pointNoChanges,{noChanges:event.target.checked});rerenderPreservingScroll();}
  if(event.target.id==='feedback-all-clear'){setAllFeedbackClear(state.checklist,event.target.checked);rerenderPreservingScroll();}
  if (event.target.id === 'context-reviewed') {contextAssistant.state.reviewed=event.target.checked;rerenderPreservingScroll();}
  if (event.target.id === 'file-input') setFile(event.target.files[0]);
  if (event.target.id === 'chat-speed') quietLog('simulation_speed_changed', { speed:playback.speed });
  if(event.target.hasAttribute('data-persona-behavior')){
    if(!event.target.checked&&!hasChallengingPersona(readContextForm(event.target.form,state.context).studentPersonas)){
      event.target.checked=true;
      toast('비협조적인 행동을 하는 가상 학생이 최소 1명 필요합니다. 다른 학생의 행동을 먼저 선택하면 대상을 바꿀 수 있습니다.',false);
    }
    const field=event.target.closest('[data-persona-card]').querySelector('[data-persona-description]');
    field.value=toggleBehaviorText(field.value,event.target.value,event.target.checked);
  }
  if (event.target.closest('#context-form')) {state.context = readContextForm(event.target.form,state.context);invalidateContextReview();}
});

app.addEventListener('input', event => {
  selectBigFiveSlider(event.target);
  if(event.target.id==='direction'){
    state.chatDraft=event.target.value;
    const send=document.querySelector('[data-action="send-intervention"]');
    if(send)send.disabled=!state.chatMode||!state.chatDraft.trim();
  }
  if (event.target.id === 'context-message') contextAssistant.state.draft=event.target.value;
  if (['teachingStyle','teacherPriorities'].includes(event.target.id)) contextAssistant.state.draft='';
  if (event.target.id === 'access-code') accessCode = event.target.value.trim();
  if (event.target.id === 'feedback') {state.feedbackNotes=event.target.value;state.checklist.allClear=false;}
  if(event.target.hasAttribute('data-point-feedback'))setPointFeedback(state.checklist,event.target.dataset.pointFeedback,{text:event.target.value});
  if(event.target.id==='feedback'||event.target.hasAttribute('data-point-feedback')){const check=document.querySelector('#feedback-all-clear');if(check)check.checked=false;}
  if (event.target.id === 'ai-review-feedback') state.proposalReviewFeedback=event.target.value;
  if (event.target.id === 'proposal-question') state.discussionDrafts[state.selectedProposalId] = event.target.value;
  if (event.target.dataset.revision) state.decisions[event.target.dataset.revision].text = event.target.value;
  if (event.target.id === 'chat-speed') {
    playback.speed = speedSteps[Number(event.target.value)];
    document.querySelector('#speed-value').textContent = `${playback.speed.toFixed(1)}×`;
  }
  if (event.target.closest('#context-form')) {state.context = readContextForm(event.target.form,state.context);invalidateContextReview();}
});

app.addEventListener('submit', event => {
  if (event.target.id === 'context-form') { event.preventDefault(); submitContext(event.target); }
});

app.addEventListener('toggle',event=>{
  if(event.target.matches('details[data-checklist-id]'))state.checklist.expandedIds=[...app.querySelectorAll('details[data-checklist-id][open]')].map(el=>el.dataset.checklistId);
},true);

app.addEventListener('keydown', event => {
  if (event.target.id === 'direction' && event.key === 'Enter' && !event.isComposing) {
    event.preventDefault(); sendDirection();
  }
  if (event.target.id === 'proposal-question' && event.key === 'Enter') {
    event.preventDefault(); void sendDiscussion();
  }
});

app.addEventListener('click', event => {
  if(event.target.matches('input[type="range"][data-big-five]')){
    selectBigFiveSlider(event.target);state.context=readContextForm(event.target.form,state.context);invalidateContextReview();
  }
  const decision = event.target.closest('[data-decision]');
  if (decision) { state.decisions[decision.dataset.id].status = decision.dataset.decision; quietLog('proposal_decision', { proposalId:decision.dataset.id, decision:decision.dataset.decision, text:state.decisions[decision.dataset.id].text }); rerenderPreservingScroll(); return; }
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (!action) return;
  if(action==='back-simulation'&&feedbackVoice.busy)return toast('녹음과 음성 정리가 끝난 뒤 시뮬레이션으로 돌아가 주세요.');
  if(['back-context','back-simulation','back-feedback','back-proposals'].includes(action)&&!confirm(BACK_NAVIGATION_MESSAGE))return;
  quietLog('button_clicked', { action });
  if (action === 'home' || action === 'new') { event.preventDefault(); if (state.stage > 1 && !confirm(BACK_NAVIGATION_MESSAGE)) return; stopPlayback(true); feedbackVoice.stop(true); location.reload(); }
  else if (action === 'context-section' || action === 'context-voice') {const section=event.target.closest('[data-section]').dataset.section;if(action==='context-voice'&&section==='teacher'&&contextAssistant.state.activeSection===section&&contextAssistant.state.open)contextAssistant.toggle();else contextAssistant.selectSection(section,action==='context-voice');}
  else if (action === 'context-open') contextAssistant.toggle();
  else if (action === 'context-send') contextAssistant.send();
  else if (action === 'context-record') void contextAssistant.record();
  else if (action === 'context-general') contextAssistant.askPersona('');
  else if (action === 'show-persona-profile') showPersonaProfile(event.target.closest('[data-id]').dataset.id);
  else if (action === 'persona-questions') {contextAssistant.askPersona(event.target.closest('[data-id]').dataset.id);document.querySelector('.context-assistant')?.scrollIntoView({block:'start',behavior:'smooth'});}
  else if (action === 'remove-file') { state.file = null; render(); }
  else if (action === 'upload') upload();
  else if (action === 'sample') { state.file = null; void upload(); }
  else if(action==='clear-big-five'){
    state.context=readContextForm(document.querySelector('#context-form'),state.context);
    const id=event.target.closest('[data-id]').dataset.id;
    state.context.studentPersonas=state.context.studentPersonas.map(p=>p.id===id?{...p,bigFiveScores:{}}:p);
    invalidateContextReview();rerenderPreservingScroll();
  }
  else if (action === 'add-persona') {
    state.context = readContextForm(document.querySelector('#context-form'),state.context);
    if (state.context.studentPersonas.length >= 8) return toast('가상 학생은 최대 8명까지 설정할 수 있습니다.');
    state.context.studentPersonas.push(newPersona(state.context.studentPersonas));
    invalidateContextReview();
    quietLog('student_persona_added', { count:state.context.studentPersonas.length });
    render();
    document.querySelector('.persona-editor:last-child')?.scrollIntoView({ block:'nearest' });
  }
  else if (action === 'remove-persona') {
    state.context = readContextForm(document.querySelector('#context-form'),state.context);
    if (state.context.studentPersonas.length <= 1) return;
    state.context.studentPersonas = state.context.studentPersonas.filter(persona => persona.id !== event.target.closest('[data-id]')?.dataset.id);
    invalidateContextReview();
    if(!hasChallengingPersona(state.context.studentPersonas)){
      state.context.studentPersonas=ensureChallengingPersona(state.context.studentPersonas);
      toast('남은 가상 학생 중 1명에게 「수업시간에 떠듦」 특징을 설정했습니다.',false);
    }
    quietLog('student_persona_removed', { count:state.context.studentPersonas.length });
    render();
  }
  else if (action === 'back-context') { stopPlayback(true); state.stage = 2; render(); }
  else if (action === 'toggle-play') { quietLog(playback.playing ? 'simulation_paused' : 'simulation_resumed', { pointId:activePoint().id, transcriptLength:state.transcript.length }); playback.playing || playback.inFlight || lessonOpening.state.phase==='preparing' ? stopPlayback() : startPlayback(); }
  else if (action === 'next-scene') { if(state.sceneIndex<state.scenes.length-1)startScene(state.sceneIndex+1); }
  else if(action==='select-scene'){const index=Number(event.target.closest('[data-index]').dataset.index);if(index!==state.sceneIndex)startScene(index);}
  else if(action==='retry-script'){playback.playing=true;void lessonOpening.resume();}
  else if(action==='review-checklist')void reviewChecklist();
  else if (action === 'select-direct' || action === 'select-guide') {
    state.chatMode=action==='select-direct'?'direct':'guide';updateInterventionControls();
    document.querySelector(`[data-action="${action}"]`)?.focus({preventScroll:true});
  }
  else if (action === 'send-intervention') sendDirection();
  else if (action === 'to-feedback') { stopPlayback(true); state.stage = 4; render(); void reviewChecklist(); }
  else if (action === 'toggle-voice') {
    event.preventDefault();const target=event.target.closest('[data-voice-target]').dataset.voiceTarget;
    if(voice.phase==='recording'&&voice.target===target){feedbackVoice.stop();return;}
    if(feedbackVoice.busy)return;
    if(target!=='general'){const open=state.checklist.expandedIds??(state.checklist.result?.findings.length?[String(state.checklist.result.findings[0].criterionId)]:[]);state.checklist.expandedIds=[...new Set([...open,target])];}
    void feedbackVoice.start(target);
  }
  else if (action === 'back-simulation') { if (feedbackVoice.busy) return toast('녹음과 음성 정리가 끝난 뒤 시뮬레이션으로 돌아가 주세요.'); state.stage = 3; render(); }
  else if (action === 'make-proposals') makeProposals();
  else if (action === 'discuss-proposal') { state.selectedProposalId = event.target.closest('[data-id]').dataset.id; quietLog('proposal_discussion_selected', { proposalId:state.selectedProposalId }); rerenderPreservingScroll(true); document.querySelector('#proposal-question')?.focus(); }
  else if (action === 'send-discussion') void sendDiscussion();
  else if (action === 'apply-discussion') applyDiscussionRevision();
  else if (action === 'dismiss-discussion') { const id = state.selectedProposalId; quietLog('proposal_discussion_revision_deferred', { proposalId:id, revision:state.pendingRevision[id] }); delete state.pendingRevision[id]; delete state.pendingRevisionReferences[id]; rerenderPreservingScroll(true); }
  else if (action === 'back-feedback') { state.stage = 4; render(); }
  else if (action === 'make-final') makeFinal();
  else if (action === 'back-proposals') { state.stage = 5; render(); }
  else if (action === 'view-before') { state.view = 'before'; render(); }
  else if (action === 'view-after') { state.view = 'after'; if (state.planMode === 'pdf') state.planMode = 'formatted'; render(); }
  else if (action === 'mode-formatted') { state.planMode = 'formatted'; render(); }
  else if (action === 'mode-raw') { state.planMode = 'raw'; render(); }
  else if (action === 'mode-pdf') { state.planMode = 'pdf'; render(); }
  else if (action === 'download') download();
});

window.addEventListener('pagehide', () => { contextAssistant.stop(true); stopPlayback(true);lessonOpening.dispose(); feedbackVoice.stop(true); if (state.originalPdfUrl) URL.revokeObjectURL(state.originalPdfUrl); });

render();

 document.addEventListener('click',event=>{
  const target=event.target.closest('[data-target-student]');if(target){const id=target.dataset.targetStudent;state.targetStudentIds=id==='all'?[]:state.targetStudentIds.includes(id)?state.targetStudentIds.filter(s=>s!==id):[...state.targetStudentIds,id];document.querySelector('#student-targets').innerHTML=studentTargets();}
  const aiQuote=event.target.closest('[data-ai-review-quote]');if(aiQuote){
    if(state.stage!==5||!state.plan.includes(aiQuote.dataset.aiReviewQuote))return;
    const scrollTop=document.querySelector('.stage-scroll')?.scrollTop||0;
    state.proposalReviewQuote=aiQuote.dataset.aiReviewQuote;state.planMode='formatted';render();
    const panel=document.querySelector('.stage-scroll');if(panel)panel.scrollTop=scrollTop;
  }
  const quote=event.target.closest('[data-checklist-quote]');if(quote){
    state.checklist.expandedIds=[...app.querySelectorAll('details[data-checklist-id][open]')].map(el=>el.dataset.checklistId);
    const scrollTop=document.querySelector('.stage-scroll')?.scrollTop||0;
    state.checklist.quote=quote.dataset.checklistQuote;
    state.planMode='formatted';render();
    const panel=document.querySelector('.stage-scroll');if(panel)panel.scrollTop=scrollTop;
  }
 });
