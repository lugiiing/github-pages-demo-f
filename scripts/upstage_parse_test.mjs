// 실제 Upstage Document Parse 호출 확인용 스크립트 (Node 18+).
// 사용법(저장소 루트에서):
//   PowerShell: $env:UPSTAGE_API_KEY="up_..."; node scripts/upstage_parse_test.mjs "Rag/지구를 지켜라! AI 분리배출 도우미 로봇 만들기.pdf"
//   bash/zsh : UPSTAGE_API_KEY=up_... node scripts/upstage_parse_test.mjs "<지도안.pdf>"
// 선택 환경변수: UPSTAGE_OCR(auto|force), UPSTAGE_MODEL, UPSTAGE_MODE(standard|enhanced|auto)
// 결과는 upstage-out/ 에 원본 응답(.raw.json)과 파싱 결과(.parsed.json, .text.txt)로 저장합니다. 이 폴더는 Git에서 제외됩니다.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { upstageParse, parseLessonPlan } from '../worker/upstage.js';
import { groundDraftLayout } from '../worker/source_grounding.js';

const file = process.argv[2];
if (!file) { console.error('PDF 경로를 인자로 주세요.'); process.exit(1); }
if (!process.env.UPSTAGE_API_KEY) { console.error('UPSTAGE_API_KEY 환경변수를 설정하세요. 키를 파일이나 코드에 쓰지 마세요.'); process.exit(1); }

const ext = extname(file).slice(1).toLowerCase();
const mime = { pdf:'application/pdf', docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }[ext];
if (!mime) { console.error('PDF 또는 DOCX만 지원합니다.'); process.exit(1); }

const bytes = await readFile(file);
const started = Date.now();
const raw = await upstageParse(process.env, { name:basename(file), mime, base64:bytes.toString('base64') });
const parsed = parseLessonPlan(raw);
const grounded = groundDraftLayout(parsed.layout, parsed.text);

await mkdir('upstage-out', { recursive:true });
const stem = 'upstage-out/' + basename(file, extname(file));
await writeFile(stem + '.raw.json', JSON.stringify(raw, null, 2));
await writeFile(stem + '.parsed.json', JSON.stringify({ matchedTemplate:parsed.matchedTemplate, stats:parsed.stats, warnings:parsed.warnings, groundingRemoved:grounded.removedCount, layout:parsed.layout }, null, 2));
await writeFile(stem + '.text.txt', parsed.text);

const categories = raw.elements.reduce((acc, element) => ({ ...acc, [element.category]:(acc[element.category] || 0) + 1 }), {});
console.log(`응답 ${((Date.now() - started) / 1000).toFixed(1)}초 · model=${raw.model} · pages=${raw.usage?.pages ?? '?'}`);
console.log('요소 분포:', categories);
console.log('양식 일치:', parsed.matchedTemplate, '·', parsed.stats);
console.log('기본정보 빈 칸:', Object.entries(parsed.layout.identity).filter(([, v]) => !v).map(([k]) => k).join(', ') || '없음');
console.log('수업 목표:', parsed.layout.objectives.map(o => o.label).join(' / '));
console.log('평가 행:', parsed.layout.evaluation.length);
for (const group of parsed.layout.flow) console.log(`  ${group.label || '(라벨 없음)'} ${group.duration} → ${group.steps.map(s => s.stage || '?').join(', ')}`);
console.log('notes:', parsed.layout.notes.map(n => n.heading || '(제목 없음)').join(' / '));
console.log('grounding 제거 수:', grounded.removedCount);
if (parsed.warnings.length) console.log('경고:\n  ' + parsed.warnings.join('\n  '));
console.log(`저장: ${stem}.raw.json / .parsed.json / .text.txt`);
