// Only explicit source labels populate the four basic fields; no subject/grade inference.
const compact=v=>String(v||'').replace(/\s/g,'');
const aliases={grade:['학년','대상','대상 학년','학년 / 대상','학교급 / 학년','수업 대상','학교급'],subject:['교과','과목','교과 / 단원','과목 / 단원'],unit:['단원','단원명'],duration:['수업 시간','차시별 수업 시간','차시당 수업 시간','학습 시간','총 수업 시간','소요 시간'],classSize:['학생 수','대상 학생 수','학급 인원','수업 인원','학습자 수']};
const labels=new Map(Object.entries(aliases).flatMap(([key,names])=>names.map(name=>[compact(name),key])));
const plain=s=>s.replace(/^\s*#{1,6}\s*/,'').replace(/^\s*[-•]\s+/,'').replace(/\*\*/g,'').trim();
const labelKey=s=>labels.get(compact(plain(s).replace(/[:：]\s*$/,'')));
// AIEDAP 양식의 학교급 표기(초6, 초5~6, 초등 6학년)를 학년 입력칸 형식으로 바꿉니다. 초등이 아니거나 모호하면 빈 문자열.
export function normalizeGrade(value){
  const text=String(value||'').replace(/\s+/g,' ').trim();
  let m=text.match(/^초(?:등학교|등)?\s*([1-6])\s*(?:학년)?$/);
  if(m)return `초등학교 ${m[1]}학년`;
  m=text.match(/^초(?:등학교|등)?\s*([1-6])\s*[~～-]\s*([1-6])\s*(?:학년)?$/);
  if(m&&+m[1]<+m[2])return `초등학교 ${m[1]}~${m[2]}학년`;
  return '';
}

// Upstage 파서의 formatted.identity(표 라벨 기준)에서 직접 채웁니다. 원문 표에 적힌 값만 쓰고 추론하지 않습니다.
export function extractLayoutBasics(layout){
  const id=layout?.identity||{},values={},evidence=[];
  const set=(field,value,sourceQuote)=>{if(value){values[field]=value;evidence.push({field,value,sourceQuote});}};
  const grade=normalizeGrade(id.schoolLevel);
  set('grade',grade,`학교급: ${id.schoolLevel}`);
  const subject=String(id.subject||'').trim(),unit=String(id.unit||'').trim();
  if(subject&&subject.length<100){
    const both=unit&&!compact(subject).includes(compact(unit));
    set('subject',both?`${subject} · ${unit}`:subject,both?`교과: ${subject}\n단원: ${unit}`:`교과: ${subject}`);
  }
  const duration=String(id.duration||'').trim();
  if(/\d+\s*(?:[~～-]\s*\d+\s*)?(?:분|시간)/.test(duration)&&duration.length<70)set('duration',duration,`수업 시간: ${duration}`);
  const tools=String(id.tools||'').replace(/\s+/g,' ').trim();
  if(tools&&tools.length<200)set('resources',tools,`활용할 AI 디지털 도구: ${tools}`);
  return {values,evidence};
}

export function extractPlanBasics(text,layout){
  const fromText=extractTextBasics(text),fromLayout=extractLayoutBasics(layout);
  const values={...fromText.values,...fromLayout.values};
  const evidence=[...fromLayout.evidence,...fromText.evidence.filter(e=>!(e.field in fromLayout.values))];
  return {values,evidence};
}

function extractTextBasics(text){
  const lines=String(text||'').split(/\r?\n/).map(plain).filter(Boolean),records=[];
  const add=(label,value,quote)=>{const field=labelKey(label);if(field&&value?.trim()&&!labelKey(value))records.push({field,value:plain(value),sourceQuote:quote});};
  for(let i=0;i<lines.length;i++){
    const line=lines[i],cells=line.split(/\||\t/).map(s=>s.trim()).filter(Boolean);
    if(cells.length>1){
      const next=lines.slice(i+1).find(row=>!/^[:|\s-]+$/.test(row));
      const nextCells=next?.split(/\||\t/).map(s=>s.trim()).filter(Boolean)||[];
      if(cells.filter(labelKey).length>=2&&nextCells.length===cells.length&&!nextCells.some(labelKey))cells.forEach((label,j)=>add(label,nextCells[j],line+'\n'+next));
      else for(let j=0;j<cells.length-1;j++)if(labelKey(cells[j]))add(cells[j],cells[j+1],line);
    }
    const entries=(cells.length>1?cells:[line]).flatMap(cell=>cell.split(/\s+(?=(?:학년|대상 학년|교과|과목|단원|수업 시간|학생 수)\s*[:：])/));
    for(const entry of entries){const match=entry.match(/^([^:：|]{1,24})\s*[:：]\s*(.+)$/);if(match)add(match[1],match[2],line);}
    if(labelKey(line)&&lines[i+1])add(line,lines[i+1],line+'\n'+lines[i+1]);
  }
  const candidates={grade:[],subject:[],unit:[],duration:[],classSize:[]};
  const push=(field,value,record)=>{if(value)candidates[field].push({value:value.trim(),sourceQuote:record.sourceQuote});};
  for(const r of records){
    if(/예시|예\s*[:：]|미정|추정|미기재|미지정|모름|불명|확인 필요|또는|혹은|□|☐/.test(r.value))continue;
    if(r.field==='grade'){
      if(/중학교|고등학교|중등|고등|유치|대학/.test(r.value))continue;
      const grades=r.value.match(/(?<!\d)(?:(?:초등학교|초등)\s*)?[1-6]\s*(?:[~·,～-]\s*[1-6]\s*)?학년/g)||[];
      // Separate class counts or alternative grade statements are ambiguous.
      const short=normalizeGrade(r.value);
      if(grades.length===1&&!/[7-9]\s*학년/.test(r.value))push('grade',grades[0],r);
      else if(!grades.length&&short)push('grade',short,r);
      else if(/^[1-6](\s*[~～-]\s*[1-6])?$/.test(r.value))push('grade',r.value+'학년',r);
      const counts=r.value.match(/\d+\s*명/g)||[];if(counts.length===1&&(grades.length===1||/학생/.test(r.value))&&!/모둠|그룹|중에서|참여 학생|교사/.test(r.value))push('classSize',counts[0],r);
    }else if(r.field==='classSize'){
      const counts=r.value.match(/\d+\s*명/g)||[];
      if(counts.length===1&&!/모둠|그룹|약|내외/.test(r.value))push('classSize',counts[0],r);
      else if(/^[1-9]\d{0,2}$/.test(r.value))push('classSize',r.value+'명',r);
    }else if(r.field==='duration'){
      if(/\d+\s*(?:[~～-]\s*\d+\s*)?(?:분|시간)/.test(r.value)&&r.value.length<70)push('duration',r.value,r);
    }else if(r.value.length<100)push(r.field,r.value,r);
  }
  const values={},evidence=[];
  const unique=field=>{const items=candidates[field],different=new Set(items.map(x=>compact(x.value)));return different.size===1?items[0]:null;};
  for(const field of ['grade','subject','duration','classSize']){
    let item=unique(field);
    if(field==='subject'&&item){const unit=unique('unit');if(unit&&!compact(item.value).includes(compact(unit.value)))item={value:item.value+' · '+unit.value,sourceQuote:item.sourceQuote+'\n'+unit.sourceQuote};}
    if(item){values[field]=item.value;evidence.push({field,...item});}
  }
  return {values,evidence};
}
