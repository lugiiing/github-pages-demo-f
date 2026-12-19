import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.js';
import { parseLessonPlan, parseTable, htmlText, UPSTAGE_URL } from './upstage.js';
import { groundDraftLayout } from './source_grounding.js';
import { assertElementaryPlan } from '../elementary_scope.js';
import { UPSTAGE_AIEDAP_FIXTURE } from './upstage_fixture.mjs';

test('표 HTML의 rowspan·colspan을 같은 셀로 펼친다', () => {
  const rows = parseTable("<table><tr><td rowspan='2'>A</td><td colspan='2'>B</td></tr><tr><td>C</td><td>D&amp;E<br>F</td></tr></table>");
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => row.map(cell => cell.text)), [['A', 'B', 'B'], ['A', 'C', 'D&E\nF']]);
  assert.equal(rows[0][0], rows[1][0]);
  assert.equal(htmlText('<p>가 &middot; 나</p>'), '가 · 나');
});

test('AIEDAP 지도안 기본정보와 수업 목표를 키로 파싱한다', () => {
  const { layout, matchedTemplate } = parseLessonPlan(UPSTAGE_AIEDAP_FIXTURE);
  assert.equal(matchedTemplate, true);
  assert.deepEqual(layout.identity, {
    region:'수도권', school:'서울언남초등학교', author:'이유림', lessonTitle:'지구를 지켜라! AI 분리배출 도우미 로봇 만들기',
    schoolLevel:'초6', subject:'실과', unit:'지속가능한 기술과 융합', topic:'환경', difficulty:'중급', lessonType:'피지컬 컴퓨팅',
    method:'프로젝트', tools:'핑퐁로봇 에듀스타트 알파, 엔트리, 패들렛, 웹캠 팩맨, 구글 설문지', sessions:'1 ~6차시 / 총 6차시', duration:'40분'
  });
  assert.equal(layout.title, layout.identity.lessonTitle);
  assert.deepEqual(layout.objectives.map(item => item.label), ['성취기준', '인공지능 관련 내용', '교과+AI융합']);
  assert.match(layout.objectives[1].text, /이미지 분류 원리[\s\S]*학습 데이터의 양과 다양성/);
});

test('평가 계획의 상·중·하를 한 행으로 묶는다', () => {
  const { layout } = parseLessonPlan(UPSTAGE_AIEDAP_FIXTURE);
  assert.equal(layout.evaluation.length, 1);
  assert.match(layout.evaluation[0].criterion, /^\[6실04-06\]/);
  assert.match(layout.evaluation[0].high, /오류를 찾아 개선/);
  assert.match(layout.evaluation[0].middle, /^인공지능의 판단 결과에 따라/);
  assert.match(layout.evaluation[0].low, /^교사 또는 동료의 도움/);
});

test('페이지에 걸친 차시와 빈 행을 정리해 6개 차시의 단계로 나눈다', () => {
  const { layout, warnings, stats } = parseLessonPlan(UPSTAGE_AIEDAP_FIXTURE);
  assert.deepEqual(layout.flow.map(group => [group.label, group.duration]), [1, 2, 3, 4, 5, 6].map(n => [`${n}차시`, '40분']));
  for (const group of layout.flow) assert.deepEqual(group.steps.map(step => step.stage), ['도입', '전개', '마무리'], group.label);
  assert.equal(stats.steps, 18);
  assert.match(layout.flow[0].steps[0].content, /^잘못된 분리배출 사례/);
  assert.equal(layout.flow[0].steps[1].tool, '패들렛');
  assert.equal(layout.flow[3].steps[0].tool, '엔트리, 핑퐁로봇 에듀스타트 알파');
  assert.match(layout.flow[5].steps[2].content, /자기평가 실시하기/);
  assert.equal(layout.flow[5].steps[2].tool, '구글 설문지');
  assert.deepEqual(warnings, []);
});

test('표 밖의 정교화·분석 결과를 notes로 보존하고 머리글·꼬리글은 버린다', () => {
  const { layout, text } = parseLessonPlan(UPSTAGE_AIEDAP_FIXTURE);
  assert.deepEqual(layout.notes.map(note => note.heading), ['정교화 결과', '4. 성취기준 및 학습자 특성 분석', '분석 결과']);
  assert.equal(layout.notes[1].items.length, 2);
  assert.match(layout.notes[1].items[0], /^선수 지식:/);
  assert.equal(layout.notes[2].paragraphs.length, 4);
  assert.doesNotMatch(text, /^AIEDAP$/m);
  assert.doesNotMatch(text, /^5$/m);
  assert.match(text, /\[페이지 6\]/);
});

test('파싱 결과가 원문 grounding과 초등 검사를 그대로 통과한다', () => {
  const { layout, text } = parseLessonPlan(UPSTAGE_AIEDAP_FIXTURE);
  const grounded = groundDraftLayout(layout, text);
  assert.equal(grounded.removedCount, 0);
  assert.deepEqual(grounded.layout.flow, layout.flow);
  assert.doesNotThrow(() => assertElementaryPlan(text, grounded.layout));
});

test('양식이 다른 문서는 matchedTemplate=false로 표시한다', () => {
  const result = parseLessonPlan({ elements:[{ category:'paragraph', page:1, content:{ text:'자유 형식 수업 메모입니다. 표가 없습니다.' } }] });
  assert.equal(result.matchedTemplate, false);
  assert.ok(result.warnings.includes('문서에서 표를 찾지 못했습니다.'));
});

test('UPSTAGE_API_KEY가 있으면 /api/upload가 OpenAI 없이 Upstage 파싱 결과를 돌려준다', async () => {
  const env = { OPENAI_API_KEY:'test', UPSTAGE_API_KEY:'up-test', DEMO_ACCESS_CODE:'abcdefghijklmnop', ALLOWED_ORIGINS:'https://demo.github.io' };
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push(String(url));
    assert.equal(String(url), UPSTAGE_URL);
    assert.equal(options.headers.authorization, 'Bearer up-test');
    assert.equal(options.body.get('model'), 'document-parse');
    assert.equal(options.body.get('document').name, 'plan.pdf');
    return new Response(JSON.stringify(UPSTAGE_AIEDAP_FIXTURE), { status:200, headers:{ 'content-type':'application/json' } });
  };
  try {
    const response = await worker.fetch(new Request('https://worker.test/api/upload', { method:'POST', headers:{ Origin:env.ALLOWED_ORIGINS, 'x-demo-access-code':env.DEMO_ACCESS_CODE }, body:JSON.stringify({ name:'plan.pdf', base64:btoa('%PDF-1.4 test') }) }), env);
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(calls.length, 1);
    assert.equal(result.parser, 'upstage-template');
    assert.equal(result.formatted.flow.length, 6);
    assert.equal(result.formatted.identity.subject, '실과');
    assert.equal(result.groundingRemoved, 0);
  } finally { globalThis.fetch = original; }
});

test('Upstage 오류 응답은 상태 코드와 함께 안내한다', async () => {
  const env = { OPENAI_API_KEY:'test', UPSTAGE_API_KEY:'bad', DEMO_ACCESS_CODE:'abcdefghijklmnop', ALLOWED_ORIGINS:'https://demo.github.io' };
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ error:{ message:'Invalid API key' } }), { status:401 });
  try {
    const response = await worker.fetch(new Request('https://worker.test/api/upload', { method:'POST', headers:{ Origin:env.ALLOWED_ORIGINS, 'x-demo-access-code':env.DEMO_ACCESS_CODE }, body:JSON.stringify({ name:'plan.pdf', base64:btoa('%PDF-1.4') }) }), env);
    const result = await response.json();
    assert.notEqual(response.status, 200);
    assert.match(result.error, /Upstage 문서 파싱 실패\(401\): Invalid API key/);
  } finally { globalThis.fetch = original; }
});

// ---------- 실제 Upstage 응답(document-parse-260930, 2026-12-20 GitHub Actions 실호출) ----------
import { readFileSync } from 'node:fs';
const REAL = JSON.parse(readFileSync(new URL('./fixtures/upstage_real_aiedap_sample.json', import.meta.url), 'utf8'));

test('실제 응답: 기본정보 14개 키와 6개 차시의 도입·전개·마무리를 찾는다', () => {
  const { layout, matchedTemplate, stats } = parseLessonPlan(REAL);
  assert.equal(matchedTemplate, true);
  assert.equal(stats.identityFields, 14);
  assert.equal(layout.identity.subject, '실과');
  assert.equal(layout.identity.author, '이유림');
  assert.deepEqual(layout.objectives.map(item => item.label), ['성취기준', '인공지능 관련 내용', '교과+AI융합']);
  assert.equal(layout.evaluation.length, 1);
  assert.deepEqual(layout.flow.map(group => group.label), ['1차시', '2차시', '3차시', '4차시', '5차시', '6차시']);
  for (const group of layout.flow) assert.deepEqual(group.steps.map(step => step.stage), ['도입', '전개', '마무리'], group.label);
});

test('실제 응답: 빈 행으로 밀려난 OCR 조각을 앞 칸에 붙이고 경고한다', () => {
  const { layout, warnings, text } = parseLessonPlan(REAL);
  assert.match(layout.flow[5].steps[1].content, /새로운 아 이디어 구상하기\.$/);
  assert.match(layout.flow[3].steps[1].content, /프로그램 구성하기\. 하고$/);
  assert.equal(warnings.filter(w => w.includes('OCR 조각')).length, 2);
  assert.doesNotMatch(text, /^하고$/m);
  assert.equal(groundDraftLayout(layout, text).removedCount, 0);
});

test('실제 응답: 정교화·분석 결과를 제목별 notes로 나누고 목록 항목을 정리한다', () => {
  const { layout } = parseLessonPlan(REAL);
  const byHeading = Object.fromEntries(layout.notes.map(note => [note.heading, note]));
  assert.equal(byHeading['분석 결과'].paragraphs.length, 4);
  assert.equal(byHeading['학습자 특성'].items.length, 5);
  assert.match(byHeading['학습자 특성'].items[0], /^선수 지식:.*부족할 수 있음\.$/);
  assert.ok(Object.values(byHeading).flatMap(note => note.items).some(item => item.startsWith('7. 성취기준 분석 결과')));
  assert.ok(byHeading['성취기준'].paragraphs[0].startsWith('[6실04-06]'));
});
