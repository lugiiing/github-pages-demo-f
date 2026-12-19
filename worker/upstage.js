// Upstage Document Parse로 AIEDAP AI 융합수업 지도안(고정 양식)을 키-딕셔너리로 파싱합니다.
// LLM 호출 없이 표의 라벨 셀을 기준으로 값을 찾습니다. 결과 스키마는 기존 layout(formatted)과 같습니다.

export const UPSTAGE_URL = 'https://api.upstage.ai/v1/document-digitization';

export async function upstageParse(env, { name, mime, base64 }, signal) {
  if (!env.UPSTAGE_API_KEY) throw new Error('Worker에 UPSTAGE_API_KEY 비밀값이 설정되지 않았습니다.');
  const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
  const form = new FormData();
  form.append('document', new Blob([bytes], { type:mime }), name);
  form.append('model', env.UPSTAGE_MODEL || 'document-parse');
  form.append('ocr', env.UPSTAGE_OCR || 'auto');
  form.append('output_formats', JSON.stringify(['html', 'text']));
  if (env.UPSTAGE_MODE) form.append('mode', env.UPSTAGE_MODE);
  let response;
  try {
    response = await fetch(UPSTAGE_URL, { method:'POST', signal, headers:{ authorization:`Bearer ${env.UPSTAGE_API_KEY}` }, body:form });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new Error('Upstage 문서 파싱 서버에 연결하지 못했습니다.');
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = body?.error?.message || body?.message || '';
    throw new Error(`Upstage 문서 파싱 실패(${response.status})${detail ? ': ' + detail : ''}`);
  }
  if (!Array.isArray(body?.elements)) throw new Error('Upstage 응답에 elements가 없습니다.');
  return body;
}

// ---------- HTML 표 → 격자 ----------
const ENTITIES = { amp:'&', lt:'<', gt:'>', quot:'"', apos:"'", nbsp:' ', middot:'·' };
const decode = value => value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
  if (code[0] === '#') return String.fromCodePoint(code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : +code.slice(1));
  return ENTITIES[code.toLowerCase()] ?? match;
});
export const htmlText = html => decode(String(html || '')
  .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|li|h\d|div)>/gi, '\n').replace(/<[^>]+>/g, ''))
  .split('\n').map(line => line.replace(/[ \t\u00a0]+/g, ' ').trim()).filter(Boolean).join('\n');
const attr = (attrs, name) => +(attrs.match(new RegExp(`${name}\\s*=\\s*['"]?(\\d+)`, 'i'))?.[1] || 1);

// rowspan·colspan을 펼친 격자. 병합 셀은 같은 객체(id)를 공유합니다.
export function parseTable(html) {
  const rows = [];
  const carry = [];
  let id = 0;
  for (const tr of String(html || '').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const row = [];
    let col = 0;
    const fillCarried = () => { while (carry[col]?.left > 0) { row[col] = carry[col].cell; carry[col].left--; col++; } };
    for (const match of tr[1].matchAll(/<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
      fillCarried();
      const rowspan = attr(match[2], 'rowspan');
      const colspan = attr(match[2], 'colspan');
      const cell = { id:id++, row:rows.length, text:htmlText(match[3]) };
      for (let k = 0; k < colspan; k++) { row[col] = cell; carry[col] = rowspan > 1 ? { cell, left:rowspan - 1 } : null; col++; }
    }
    fillCarried();
    for (let c = col; c < carry.length; c++) if (carry[c]?.left > 0) { row[c] = carry[c].cell; carry[c].left--; }
    rows.push(row);
  }
  return rows;
}
const uniqueCells = row => {
  const seen = new Set();
  return row.filter(cell => cell && !seen.has(cell.id) && seen.add(cell.id));
};

// ---------- 양식 라벨 ----------
const label = text => String(text || '').replace(/[^\p{L}\p{N}+]/gu, '');
const IDENTITY = { 소속권역:'region', 소속학교:'school', 이름:'author', 수업명:'lessonTitle', 학교급:'schoolLevel', 교과:'subject', 단원:'unit', 주제:'topic', 난이도:'difficulty', 수업유형:'lessonType', 수업방식:'method', 활용할AI디지털도구:'tools', 차시:'sessions', 수업시간:'duration' };
const OBJECTIVES = new Set(['성취기준', '인공지능관련내용', '교과+AI융합']);
const GROUP_LABELS = new Set(['수업목표', 'AIEDAPAI융합수업지도안']);
const EVAL_HEADERS = new Set(['성취기준', '성취기준별성취수준', '상', '중', '하']);
const STAGES = new Set(['도입', '전개', '마무리', '정리']);
// 표 밖 본문에서 문단으로 인식돼도 제목으로 다룰 양식 고정 라벨
const NOTE_HEADINGS = new Set(['정교화결과', '분석결과', '성취기준', '학습자특성']);
// 병합된 단계 칸의 아래 빈 행에 들어온 짧은 글은 OCR이 줄바꿈 조각을 밀어낸 것으로 봅니다(실제 응답에서 확인).
const FRAGMENT_MAX = 20;
const BULLET = /^[●○■□▪•·\-*]\s*/;
const isLabel = text => { const key = label(text); return key in IDENTITY || OBJECTIVES.has(key) || GROUP_LABELS.has(key); };
const SESSION = /(\d+)\s*차시(?:\s*[·ㆍ•.\-/]?\s*(\d+\s*분))?/;
const emptyIdentity = () => Object.fromEntries(Object.values(IDENTITY).map(key => [key, '']));

const elementText = element => (element?.content?.text?.trim()) || htmlText(element?.content?.html || element?.content?.markdown || '');
const SKIPPED = new Set(['header', 'footer']);

export function parseLessonPlan(response) {
  const elements = (response?.elements || []).filter(element => !SKIPPED.has(element.category));
  const warnings = [];
  const identity = emptyIdentity();
  const objectives = [];
  const evaluation = [];
  const flow = [];
  const notes = [];
  const textLines = [];
  let page = 0;
  let section = 'identity';
  let lastStage = '';
  let tableCount = 0;

  let position = { table:0, row:0 };
  const newGroup = () => { flow.push({ label:'', duration:'', steps:[], start:{ ...position } }); lastStage = ''; return flow.at(-1); };
  // rowspan이 어긋나 이전 차시 라벨이 다음 차시 행까지 이어져도, 그 차시의 헤더보다 앞에서 시작한 셀은 라벨로 쓰지 않습니다.
  const ownCell = (group, cell) => position.table > group.start.table || cell.row >= group.start.row;
  const setSession = (group, text) => {
    const match = String(text).match(SESSION);
    if (!match) return false;
    if (!group.label) { group.label = `${match[1]}차시`; group.duration = match[2]?.replace(/\s+/g, '') || ''; }
    return true;
  };

  const handleRow = cells => {
    const texts = cells.map(cell => cell.text);
    const keys = texts.map(label);
    const filled = texts.filter(Boolean);
    if (filled.length === 1 && label(filled[0]) === '평가계획') { section = 'evaluation'; return; }
    if (filled.length === 1 && label(filled[0]) === '수업흐름') { section = 'flow'; return; }
    if (!filled.length) return;

    if (section === 'identity') {
      for (let i = 0; i < cells.length; i++) {
        const key = keys[i];
        if (GROUP_LABELS.has(key)) continue;
        const field = IDENTITY[key];
        if (!field && !OBJECTIVES.has(key)) continue;
        const labelText = texts[i];
        const next = cells[i + 1];
        const value = next && !isLabel(next.text) ? next.text : '';
        if (next && !isLabel(next.text)) i++;
        if (field) identity[field] = value;
        else if (value) objectives.push({ label:labelText, text:value });
      }
      return;
    }

    if (section === 'evaluation') {
      if (keys.filter(Boolean).every(key => EVAL_HEADERS.has(key))) return;
      if (cells.length >= 4) {
        const [criterion, high, middle, low] = texts;
        evaluation.push({ criterion, high, middle, low });
      } else {
        warnings.push(`평가 계획에서 4칸이 아닌 행을 건너뜀: ${filled.join(' | ').slice(0, 80)}`);
      }
      return;
    }

    // section === 'flow'
    if (keys.includes('단계') && keys.includes('수업내용')) {
      const group = newGroup();
      cells.filter(cell => cell.row === position.row).forEach(cell => setSession(group, cell.text));
      return;
    }
    let group = flow.at(-1) || newGroup();
    const sessionIndex = cells.findIndex(cell => SESSION.test(cell.text));
    const ownSession = sessionIndex >= 0 && ownCell(group, cells[sessionIndex]);
    if (ownSession) {
      const found = cells[sessionIndex].text.match(SESSION);
      if (group.label && group.label !== `${found[1]}차시`) group = newGroup();
      setSession(group, cells[sessionIndex].text);
    }
    const stageIndex = cells.findIndex(cell => STAGES.has(label(cell.text)));
    const rest = stageIndex >= 0 ? cells.slice(stageIndex + 1) : cells.filter((_, i) => i !== sessionIndex && cells[i].text !== '');
    const stageCell = stageIndex >= 0 ? cells[stageIndex] : null;
    const stage = stageCell ? stageCell.text.trim() : lastStage;
    const content = rest[0]?.text || '';
    const tool = rest[1]?.text || '';
    if (!content && !tool) return;
    const previous = group.steps.at(-1);
    if (previous?.stageCell && previous.stageCell === stageCell && content && !tool && content.length <= FRAGMENT_MAX) {
      previous.contentCell.text = `${previous.contentCell.text} ${content}`;
      rest[0].text = '';
      previous.content = previous.contentCell.text;
      warnings.push(`${group.label || '?'} ${stage}: 빈 행에 분리된 OCR 조각 "${content}"을(를) 앞 칸 끝에 붙였습니다. 원문 위치와 대조가 필요합니다.`);
      return;
    }
    if (!stage) warnings.push(`단계(도입·전개·마무리)를 찾지 못한 수업 내용: ${content.slice(0, 60)}`);
    if (rest.length > 2) warnings.push(`수업 흐름 행의 셀 수가 예상보다 많음(${rest.length}칸): ${content.slice(0, 60)}`);
    lastStage = stage;
    group.steps.push({ stage, content, tool, stageCell, contentCell:rest[0] });
  };

  const addNoteText = (element, text) => {
    const heading = element.category?.startsWith('heading') || NOTE_HEADINGS.has(label(text));
    text = text.replace(/\s*\n\s*/g, ' ').trim();
    if (heading || !notes.length) notes.push({ heading:heading ? text : '', paragraphs:[], items:[] });
    if (heading) return;
    const note = notes.at(-1);
    if (element.category === 'list') note.items.push(...text.replace(BULLET, '').split(/\s+(?=\d+\.\s)/).map(item => item.trim()).filter(Boolean));
    else note.paragraphs.push(text);
  };

  for (const element of elements) {
    if (element.page && element.page !== page) { page = element.page; textLines.push(`[페이지 ${page}]`); }
    if (element.category === 'table') {
      tableCount++;
      const seen = new Set();
      const rows = parseTable(element.content?.html);
      for (const [rowIndex, row] of rows.entries()) {
        position = { table:tableCount, row:rowIndex };
        const cells = uniqueCells(row);
        handleRow(cells);
        // 셀 객체를 보관했다가 마지막에 글로 만듭니다. OCR 조각을 앞 칸에 붙이면 원문 텍스트에도 같은 위치로 반영됩니다.
        textLines.push(cells.filter(cell => !seen.has(cell.id) && seen.add(cell.id)));
      }
      continue;
    }
    const text = elementText(element);
    if (!text) continue;
    textLines.push(text);
    if (GROUP_LABELS.has(label(text)) || ['평가계획', '수업흐름'].includes(label(text))) continue;
    if (flow.length || section === 'flow') addNoteText(element, text);
  }

  const cleanFlow = flow.filter(group => group.steps.length).map(({ start, ...group }) => ({ ...group, steps:group.steps.map(({ stage, content, tool }) => ({ stage, content, tool })) }));
  cleanFlow.forEach((group, index) => {
    if (group.label) return;
    const next = cleanFlow[index + 1]?.label.match(/\d+/)?.[0];
    const previous = cleanFlow[index - 1]?.label.match(/\d+/)?.[0];
    warnings.push(`${index + 1}번째 차시의 라벨을 찾지 못했습니다${next || previous ? ' (앞뒤 차시로 보아 ' + (next ? +next - 1 : +previous + 1) + '차시로 추정)' : ''}.`);
  });

  const identityCount = Object.values(identity).filter(Boolean).length;
  const matchedTemplate = identityCount >= 3 && cleanFlow.length > 0;
  if (!tableCount) warnings.push('문서에서 표를 찾지 못했습니다.');
  const layout = {
    title:identity.lessonTitle, identity, objectives, evaluation, flow:cleanFlow,
    notes:notes.filter(note => note.paragraphs.length || note.items.length)
  };
  return {
    text:textLines.map(line => typeof line === 'string' ? line : line.map(cell => cell.text.replace(/\n/g, ' ')).filter(Boolean).join(' | ')).filter(Boolean).join('\n').trim(), layout, matchedTemplate, warnings,
    stats:{ pages:page, tables:tableCount, identityFields:identityCount, sessions:cleanFlow.length, steps:cleanFlow.reduce((sum, group) => sum + group.steps.length, 0) }
  };
}
