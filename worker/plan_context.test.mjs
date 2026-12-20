import test from 'node:test';
import assert from 'node:assert/strict';
import {extractPlanBasics} from '../plan_context.js';
import {SAMPLE_PLAN} from '../sample_plan.js';
import {renderContextStage,readContextForm} from '../context_stage.js';
import {renderPersonaSummary} from '../persona_profile.js';
import {PERSONA_KEYWORDS} from '../persona_keywords.js';

test('basic prefill takes explicit source labels and leaves unstated grade and class size empty',()=>{
  const sample=extractPlanBasics(SAMPLE_PLAN);assert.deepEqual(sample.values,{subject:'과학 · 물의 상태 변화',duration:'각 40분'});
  const source='학교급: 초등학교\n대상 학년: 5학년\n교과: 국어\n단원: 근거를 말해요\n수업 시간: 40분\n학생 수: 24명\n자료: 모둠별 태블릿';
  const result=extractPlanBasics(source);assert.deepEqual(result.values,{grade:'5학년',subject:'국어 · 근거를 말해요',duration:'40분',classSize:'24명'});assert.equal(result.evidence.length,4);assert.ok(result.evidence.every(e=>e.sourceQuote.split('\n').every(q=>source.includes(q))));
});
test('prefill supports vertical OCR labels, paired tables and header tables without inferring missing facts',()=>{
  assert.deepEqual(extractPlanBasics('학년\n초등학교 3학년\n교과\n수학\n학생 수\n20명').values,{grade:'초등학교 3학년',subject:'수학',classSize:'20명'});
  assert.deepEqual(extractPlanBasics('| 학년 | 4학년 | 교과 | 도덕 |\n| 수업 시간 | 40분 | 학생 수 | 22명 |').values,{grade:'4학년',subject:'도덕',duration:'40분',classSize:'22명'});
  assert.deepEqual(extractPlanBasics('| 학교급 | 학년 | 교과 | 학생 수 |\n|---|---|---|---|\n| 초등 | 6학년 | 실과 | 26명 |').values,{grade:'6학년',subject:'실과',classSize:'26명'});
  assert.deepEqual(extractPlanBasics('| 학년: 5 | 교과: 수학 | 학생 수: 24 |').values,{grade:'5학년',subject:'수학',classSize:'24명'});
});
test('conflicts, examples and activity numbers do not become basic facts',()=>{
  const source='성취기준: [6과01-01]\n활동: 5학년 학생 4명이 모둠을 구성하고 10분 동안 과학 이야기를 읽는다.\n학년: 미정\n학생 수: 예시 24명\n수업 시간: 40분\n수업 시간: 80분\n대상: 5학년 또는 6학년\n학생 수: 남학생 12명, 여학생 12명';
  assert.deepEqual(extractPlanBasics(source).values,{});
  assert.deepEqual(extractPlanBasics('학년: 15학년\n학생 수: 모둠별 4명').values,{});
  assert.deepEqual(extractPlanBasics('교과: 국어 또는 수학\n대상: □3학년 □4학년').values,{});
  assert.deepEqual(extractPlanBasics('대상: 초등학교 교사 20명').values,{});
});
test('context form keeps hidden student traits when visible fields change',()=>{
  const original=globalThis.FormData;globalThis.FormData=class{*[Symbol.iterator](){yield ['subject','수학'];}};
  const context={specialistTeachers:['과학'],studentPersonas:[{id:'p1',traits:{emotion:'긴장함',misconceptions:'물방울이 컵에서 샌다고 생각함'},description:'이전 설명',keywords:['발표에 신중']}]};
  const card={dataset:{personaId:'p1'},querySelector:()=>({value:'새로 편집한 설명'}),querySelectorAll:selector=>selector==='[data-persona-keyword]:checked'?[{value:'수업시간에 떠듦'}]:[]};
  try{const next=readContextForm({querySelectorAll:()=>[card]},context);assert.equal(next.subject,'수학');assert.deepEqual(next.studentPersonas[0].traits,context.studentPersonas[0].traits);assert.deepEqual(next.studentPersonas[0].keywords,['발표에 신중','수업시간에 떠듦']);assert.equal(next.studentPersonas[0].description,'새로 편집한 설명');assert.deepEqual(next.specialistTeachers,['과학']);}finally{globalThis.FormData=original;}
});
test('Step 2 hides the long profile and teacher selector, exposes read-only profiles on demand',()=>{
  const persona={id:'a',keywords:['도전적임'],description:'사례를 좋아함',traits:{emotion:'기대함',name:'<script>가상 이름</script>'}};
  const assistant={messages:[],questions:[],changes:[],open:false};
  const html=renderContextStage({studentPersonas:[persona]},PERSONA_KEYWORDS,assistant);
  assert.doesNotMatch(html,/data-persona-trait=|data-specialist|학생 특성 자세히 설정|함께 참여할 교과 교사/);assert.match(html,/show-persona-profile/);assert.match(html,/Big Five/);assert.doesNotMatch(html,/도전적임/);assert.match(html,/학생의 선행 지식상태/);assert.match(html,/수업시간에 떠듦/);
  const profile=renderPersonaSummary(persona,0);assert.match(profile,/기대함/);assert.match(profile,/사례를 좋아함/);assert.doesNotMatch(profile,/<script>|<textarea/);
});

import {extractLayoutBasics,normalizeGrade} from '../plan_context.js';
import {parseLessonPlan} from './upstage.js';
import {readFileSync} from 'node:fs';

test('학교급 표기 초6·초5~6을 학년 입력칸 형식으로 바꾸고 초등이 아니면 비운다',()=>{
  assert.equal(normalizeGrade('초6'),'초등학교 6학년');
  assert.equal(normalizeGrade('초 3'),'초등학교 3학년');
  assert.equal(normalizeGrade('초등 4학년'),'초등학교 4학년');
  assert.equal(normalizeGrade('초5~6'),'초등학교 5~6학년');
  for(const value of ['중1','초7','초등','초6, 초5','',undefined])assert.equal(normalizeGrade(value),'',String(value));
});

test('Upstage 파싱 결과(formatted.identity)로 학년·과목/단원·수업 시간·활용 자원을 채운다',()=>{
  const layout={identity:{schoolLevel:'초6',subject:'국어',unit:'함께 연극을 즐겨요',duration:'80분 (블록)',tools:'뤼튼 트레이닝, 오토드로우'}};
  const result=extractLayoutBasics(layout);
  assert.deepEqual(result.values,{grade:'초등학교 6학년',subject:'국어 · 함께 연극을 즐겨요',duration:'80분 (블록)',resources:'뤼튼 트레이닝, 오토드로우'});
  assert.equal(result.evidence.length,4);
  assert.equal(result.evidence[0].sourceQuote,'학교급: 초6');
  assert.deepEqual(extractLayoutBasics({identity:{schoolLevel:'중2',duration:'블록 수업'}}).values,{});
});

test('실제 Upstage 응답 전체 흐름: 텍스트와 구조 결과를 합쳐 학년이 비지 않는다',()=>{
  const real=JSON.parse(readFileSync(new URL('./fixtures/upstage_real_aiedap_sample.json',import.meta.url),'utf8'));
  const {text,layout}=parseLessonPlan(real);
  const result=extractPlanBasics(text,layout);
  assert.equal(result.values.grade,'초등학교 6학년');
  // 실제 OCR은 셀 안 줄바꿈 자리에 공백을 넣는다("융 합"). 값 자체는 공백을 무시하고 비교한다.
  assert.equal(result.values.subject.replace(/\s/g,''),'실과·지속가능한기술과융합');
  assert.equal(result.values.duration,'40분');
  assert.match(result.values.resources,/^핑퐁로봇 에듀스타트 알파, 엔트리/);
  assert.equal(new Set(result.evidence.map(e=>e.field)).size,result.evidence.length);
  // 구조 결과가 없을 때(OpenAI 경로)도 텍스트의 "학교급 | 초6"에서 학년을 찾는다.
  assert.equal(extractPlanBasics(text).values.grade,'초등학교 6학년');
});
