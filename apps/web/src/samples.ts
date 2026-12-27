import { empty, now, uid } from '@idk/engine'
import type { Artifact, Format, Workspace } from '@idk/contracts'

export const samples = [
  {
    id: 'trip',
    title: '알프스 여행 플래너',
    format: 'prototype',
    type: 'UI·UX',
    goal: '스위스 여행을 준비하는 사람이 마음에 드는 코스를 찾고 일정에 저장할 수 있는 여행 앱을 만들어 줘.',
  },
  {
    id: 'fund',
    title: '개인 자산 대시보드',
    format: 'prototype',
    type: '데이터',
    goal: '처음 투자하는 사람이 보유 자산의 흐름을 비교할 수 있는 간결한 대시보드를 보여줘.',
  },
  {
    id: 'sound',
    title: '헤드폰 브랜드 랜딩 페이지',
    format: 'prototype',
    type: 'UI·UX',
    goal: '신제품 헤드폰의 색과 디자인에 집중하고 제품 옵션을 직접 선택할 수 있는 랜딩 페이지를 탐색해 줘.',
  },
  {
    id: 'brief',
    title: '독립 서점 서비스 기획',
    format: 'plan',
    type: '제품 기획',
    goal: '한 달에 한 권, 동네 독립 서점을 위한 반복 방문 경험을 기획해 줘.',
  },
  {
    id: 'essay',
    title: '산책에 관한 짧은 글',
    format: 'document',
    type: '글쓰기',
    goal: '퇴근 후 십 분의 산책을 일상에 들이는 이야기를 세 가지 문체로 써 줘.',
  },
  {
    id: 'select',
    title: '나에게 맞는 작업실 찾기',
    format: 'decision',
    type: '의사결정',
    goal: '접근성과 조용한 환경을 놓치지 않으면서 작업 공간을 고르고 싶어.',
  },
] as const
export type Sample = (typeof samples)[number]

const cards: Record<Sample['id'], [string, string, string, string][]> = {
  trip: [
    [
      '풍경부터 고르기',
      '원하는 풍경을 먼저 선택하고 그곳에서 보낼 하루를 계획합니다.',
      '사진 하나에 집중하는 첫 화면',
      '북마크로 코스를 담는 흐름',
    ],
    [
      '나의 하루 일정',
      '걷는 시간과 이동 경로가 보이는 일정표에서 바로 코스를 추가합니다.',
      '시간순으로 정리한 일정',
      '날짜가 다른 일정의 추가·삭제',
    ],
    [
      '테마별 추천',
      '호수와 산, 산책길 중 관심사에 따라 추천 코스를 찾습니다.',
      '테마에 맞춘 동적 추천',
      '장소를 바꾸어 비교하는 버튼',
    ],
  ],
  fund: [
    [
      '자산 흐름',
      '지금까지의 자산 변화를 큰 숫자와 추세선으로 살펴보세요.',
      '총 자산을 먼저 보여주는 요약',
      '기간별 추세 전환',
    ],
    [
      '오늘의 잔액',
      '이번 달 잔액과 변동액을 밝은 화면에서 함께 확인합니다.',
      '밝은 배경과 짙은 선',
      '기간별 수익 금액 표시',
    ],
    [
      '목표 달성률',
      '저축 목표까지 남은 금액을 확인하고 자유롭게 목표를 조정합니다.',
      '목표 달성률 강조',
      '목표 금액 직접 설정',
    ],
  ],
  sound: [
    [
      '소리의 색',
      '제품을 크게 보여주고 색상을 한 번에 비교하게 합니다.',
      '대담한 두 줄 헤드라인',
      '한 번에 색상을 바꾸는 버튼',
    ],
    [
      '제품 상세',
      '착용감과 배터리 성능을 비교하고 수량을 결정합니다.',
      '사진과 사양의 분리',
      '수량에 맞춘 금액 계산',
    ],
    [
      '나만의 조합',
      '제품을 원하는 색으로 바꾸면서 나만의 조합을 만듭니다.',
      '제품 중심의 세로형 구성',
      '확정한 조합을 요약',
    ],
  ],
  brief: [
    [
      '서점 주인의 편지',
      '책 한 권과 편지 한 장으로 매달 다시 찾을 이유를 만듭니다.',
      '책을 고르는 기준',
      '지난달 추천과 이어지는 짧은 편지',
    ],
    [
      '이웃의 책장',
      '다른 독자가 남긴 한 문장을 보고 다음 책을 고릅니다.',
      '동네 독자의 익명 추천',
      '읽고 난 뒤 한 줄 남기기',
    ],
    [
      '계절 책 산책',
      '동네의 산책길 한 곳과 그 길에 어울리는 책을 연결합니다.',
      '월별 테마 지도',
      '방문 스탬프와 다음 달 예고',
    ],
  ],
  essay: [
    ['천천히 가는 길', '짧은 에세이', '풍경으로 시작하는 문장', '작은 감각으로 돌아오는 결말'],
    ['현관 앞의 운동화', '친근한 편지', '가까운 사람에게 건네는 질문', '부담 없는 초대'],
    ['산책의 기술', '실용적인 매거진 원고', '쉽게 따라할 수 있는 세 단계', '오늘 시작하는 실험'],
  ],
  select: [
    ['이동 시간 우선', '가까운 곳에서 지키는 일상', '접근성 중심', '실제 이동 기록으로 확인'],
    ['집중 시간 우선', '방해받지 않는 공간에서 몰입', '소음과 환경 중심', '오전과 오후에 한 번씩 방문'],
    ['비용 우선', '고정비를 줄이는 조합', '유연한 단기 계약', '한 달간 사용 빈도를 확인'],
  ],
}
const articles = [
  `건너편 빵집은 저녁 여덟 시에 불을 끈다. 몰랐던 일이다. 매일 그 앞을 지나 집으로 돌아오면서도.\n\n지난 수요일부터 한 정거장 먼저 내린다. 시간을 재 보니 십 분이 더 걸렸다. 신호등을 두 번 건너고, 고양이가 종종 앉아 있는 담벼락을 따라 걷는다. 집에 도착했을 때는 놀랍게도 회사에서 마지막으로 읽은 문장이 생각나지 않았다.\n\n오늘은 빵집 불이 꺼지기 전에 도착했다. 따뜻한 식빵을 한 봉지 샀다.`,
  `요즘은 어떻게 하루를 끝내? 나는 현관 앞에 운동화를 한 켤레 꺼내 놨어.\n\n집에 오자마자 한 바퀴만 돌고 들어오려고. 귀찮은 날엔 우편함까지만 가도 된다고 스스로에게 말해. 신기하게도 문을 열고 나면 조금만 더 가 보고 싶어져.\n\n이번 주에는 같이 걸을까? 십 분이면 충분해.`,
  `퇴근 직후의 십 분을 예약해 보자. 준비물은 편한 신발 한 켤레면 충분하다.\n\n## 익숙한 길에서 하나만 바꾸기\n늘 왼쪽으로 꺾던 모퉁이에서 오른쪽으로 가 보자.\n\n## 한 가지 소리 고르기\n나뭇잎 소리든, 열차 소리든 좋다. 오늘 처음 알아차린 소리를 찾아본다.\n\n## 돌아오면 한 줄 남기기\n내일 다시 들르고 싶은 곳을 적어 둔다. 오늘은 어느 길부터 걸을까?`,
]
function artifact(s: Sample, index: number, f = ''): Artifact {
  const [title, summary, a, b] = cards[s.id][index]
  const item: Artifact = {
    title,
    summary,
    parts: [
      { label: '표현', value: a },
      { label: '동작', value: b },
    ],
    markdown: '',
    sources: [],
    files: {},
  }
  if (s.id === 'essay') item.markdown = articles[index]
  else if (s.id === 'brief')
    item.markdown = `## 해결할 문제\n첫 방문 이후 새로 들어온 책을 발견하기 어렵다. ${a}에 집중한다.\n\n## 첫 경험\n주말에 방문한 독자는 입구의 작은 카드에서 이번 달 이야기를 발견한다. 관심이 생기면 책 일부를 읽고 다음 방문을 위한 실마리를 가져간다.\n\n## 반복할 이유\n${b}. 회원가입 없이도 참여할 수 있다.\n\n## 확인할 것\n- 한 달에 한 번 담당자가 내용을 바꿀 수 있어야 한다.\n- 첫 독자가 별도 설명 없이 다음 행동을 선택할 수 있어야 한다.\n- 다음 달에는 다시 찾아온 독자에게 직접 이유를 묻는다.`
  else if (s.id === 'select') {
    item.markdown =
      '### 이 선택을 확인하는 방법\n' + b + '. 숫자는 사용자가 직접 바꿀 수 있는 예시 점수입니다.'
    item.table = {
      columns: ['공간', '접근성', '조용함', '비용'],
      rows: [
        ['동네 공유 공간', '5', '2', '3'],
        ['작은 개인실', '2', '5', '2'],
        ['구립 열람실', '3', '3', '5'],
      ],
      weights: [
        [5, 2, 2],
        [2, 5, 2],
        [2, 2, 5],
      ][index],
    }
  } else {
    item.files['index.html'] = demoHtml(s.id, index, f)
    item.checks = [{ selector: 'button' }]
    item.markdown = `### 사용해 보기\n${b}을 확인해 보세요. 화면 크기와 데이터 상태를 바꿔 보거나 요소를 선택해 고정할 수 있습니다.\n\n### 디자인 의도\n${a}. 같은 입력으로 다른 후보와 비교해 보세요.`
  }
  return item
}
export async function example(s: Sample): Promise<Workspace> {
  let f = ''
  if (s.id === 'trip' || s.id === 'sound') {
    const img = await fetch('/art/' + (s.id === 'trip' ? 'alps' : 'audio') + '.webp').then((r) => r.blob())
    f = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = reject
      reader.readAsDataURL(img)
    })
  }
  const id = uid()
  return {
    ...empty(),
    active: id,
    sample: s.id,
    rounds: [
      {
        id,
        createdAt: now(),
        format: s.format as Format,
        goal: s.goal,
        action: 'new',
        strategy: 'varied',
        change: '',
        pins: [],
        excluded: [],
        decisions: [],
        context: [],
        parents: [],
        blind: false,
        uploads: [],
        urls: [],
        search: false,
        candidates: [0, 1, 2].map((i) => ({
          id: uid(),
          angle: cards[s.id][i][0],
          content: artifact(s, i, f),
        })),
      },
    ],
  }
}
export const trend =
  'M0 142 L14 126 29 133 43 100 56 104 73 77 87 96 101 91 112 114 131 116 146 90 163 84 184 47 199 62 215 51 225 61 241 37 253 40 269 15 281 21 300 7'
function demoHtml(kind: string, i: number, img: string) {
  const css = `*{box-sizing:border-box}body{margin:0;font:14px/1.45 system-ui,sans-serif;letter-spacing:-.03em}h1,h2,h3,p{margin:0}h1{font:700 clamp(36px,7vw,74px)/1.02 system-ui;letter-spacing:-.055em}button,input{font:inherit;font-weight:600;cursor:pointer;border:0;border-radius:100px;padding:11px 18px}input{border:1px solid #aaa;max-width:70%}button:hover{filter:brightness(.88)}button:focus-visible{outline:3px solid #9982fb}header,.row{display:flex;justify-content:space-between;align-items:center;gap:12px}header{font-weight:680;position:relative;z-index:1}main{max-width:1220px;margin:auto;padding:clamp(18px,5vw,48px);min-height:100vh}section{padding:1.3rem 0;position:relative}small{font-size:12px;display:block;opacity:.75}.tiny{font-size:11px;letter-spacing:.08em;text-transform:uppercase}#alt{display:none;padding:24px;margin:32px;border-radius:18px;background:#f5f5f5;color:#242424;font-weight:600}body.alt main{display:none}body.alt #alt{display:block}body.long h1::after{content:' · 지금 가장 기대하는 새로운 시작을 자세히 살펴보세요';font-size:.85em;overflow-wrap:anywhere}#notes{margin-top:14px;font-weight:600}`
  let style = '',
    content = '',
    script = ''
  if (kind === 'trip') {
    style = `body{background:#f7f6ef;color:#112d36}.hero{background:linear-gradient(110deg,#0918228a,#02152700),url('${img}') center/cover;color:white;padding:24px;border-radius:22px;display:flex;flex-direction:column;justify-content:flex-end;min-height:clamp(235px,48vh,600px);margin-bottom:24px}.hero p{margin:12px 0}button{background:#193e39;color:white}.hero button{background:white;color:#10261d}li{list-style:none;display:flex;align-items:center;gap:15px;padding:16px 0;border-bottom:1px solid #15382629}ul{padding:0}li b{flex:1}em{font:italic 500 18px Georgia}span{font-size:12px}@media(min-width:700px){.hero{padding:45px} .mainrow{display:grid;grid-template-columns:1fr 1fr;gap:25px}}`
    const schedule = `<div><div class="row"><h2>오늘의 코스</h2><small id="saveCount">0곳 저장</small></div><ul>${['그린델발트 산책', '피르스트 전망대', '바흐알프 호수'].map((t, k) => `<li><span>${['09:00', '11:30', '14:00'][k]}</span><b>${t}</b><button data-add>+ 담기</button></li>`).join('')}</ul></div>`
    const hero = `<div class="hero" data-idk="hero"><span class="tiny">Swiss Alps · 01</span><h1 id="name">Grindelwald</h1><p id="topic">알프스의 초록 능선에서 보내는 하루</p><div><button id="next">다음 여행지 →</button></div></div>`
    content = `<header><em>Roam.</em><span>스위스 · 3박 4일</span></header><section class="${i === 1 ? 'mainrow' : ''}">${i === 2 ? '<div class="row" style="margin-bottom:18px"><button data-filter>호수</button><button data-filter>산길</button><button data-filter>마을</button></div>' : ''}${i === 1 ? schedule + hero : hero + schedule}<div id="notes" aria-live="polite"></div></section>`
    script = `let cur=0;function set(k){cur=k;nameEl.textContent=['Grindelwald','Interlaken','Lauterbrunnen'][k];topic.textContent=['알프스의 초록 능선에서 보내는 하루','두 호수 사이를 천천히 걷기','폭포가 흐르는 마을 탐험'][k]}
 const nameEl=document.querySelector('#name');document.querySelector('#next').onclick=()=>set((cur+1)%3)
 document.querySelectorAll('[data-filter]').forEach((b,j)=>b.onclick=()=>set([1,0,2][j]))
 document.querySelectorAll('[data-add]').forEach(b=>b.onclick=()=>{let on=b.classList.toggle('added');b.textContent=on?'✓ 저장됨':'+ 담기';saveCount.textContent=document.querySelectorAll('.added').length+'곳 저장';notes.textContent=b.parentNode.querySelector('b').textContent+(on?'을 담았습니다.':'을 제외했습니다.')})`
  } else if (kind === 'fund') {
    style = `body{background:${i === 1 ? '#f6faf4;color:#173b33' : '#142c23;color:#f4fbf6'}}button{background:#ffffff22;color:inherit;border:1px solid #a2aa9738;padding:6px 14px}.active{background:#c5f8a8;color:#152819}h1{margin-top:8px;font-size:clamp(28px,6vw,66px)}svg{display:block;margin:18px 0;width:100%;height:clamp(140px,32vh,330px)}footer{display:flex;justify-content:space-between;gap:8px;margin-top:30px}footer div{padding:15px;border:1px solid #748a8044;flex:1;border-radius:12px}#gain{color:${i === 1 ? '#067058' : '#acf9a8'}}`
    content = `<header>Folio <small>My portfolio</small></header><section><small>총 자산</small><h1 data-idk="total">₩ 24,860,000</h1><p id="gain">+ 8.4% &nbsp; 지난 1개월</p>${i === 2 ? '<p id="progress"></p><input id="target" type="number" min="1000" value="35000000" aria-label="목표 금액"><button class="active" id="set">설정</button>' : ''}
 <svg viewBox="0 0 300 165" preserveAspectRatio="none"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#98ea88" stop-opacity=".45"/><stop offset="1" stop-color="#98ea88" stop-opacity="0"/></linearGradient></defs><path id="area" fill="url(#g)" d="${trend} V165 H0 Z"/><path id="line" fill="none" stroke="${i === 1 ? '#117765' : '#bcf595'}" stroke-width="2" d="${trend}"/></svg>
 <div class="row" data-idk="period">${['1주', '1개월', '6개월', '1년'].map((v, k) => `<button class="${k === 1 ? 'active' : ''}" data-filter>${v}</button>`).join('')}</div>
 <footer><div><small>현금</small><b>486만 원</b></div><div><small>투자</small><b>2,000만 원</b></div></footer></section>`
    script = `document.querySelectorAll('[data-filter]').forEach((b,j)=>b.onclick=()=>{document.querySelectorAll('[data-filter]').forEach(x=>x.classList.remove('active'));b.classList.add('active');gain.textContent='+ '+['1.2','8.4','12.5','23.9'][j]+'% · 지난 '+b.textContent;let d=['M0 90 L42 36 102 68 169 24 226 53 300 30','${trend}','M0 150 L64 120 110 128 160 112 205 72 239 90 300 34','M0 150 L42 128 89 94 130 111 199 57 227 85 254 13 300 23'][j];line.setAttribute('d',d);area.setAttribute('d',d+' V165 H0 Z')})
 if(document.querySelector('#set'))document.querySelector('#set').onclick=()=>{document.querySelector('#progress').textContent=Number(target.value)>0?'달성률 '+Math.round(24860000/Number(target.value)*100)+'%':'목표 금액을 입력하세요.'}`
  } else {
    style = `body{background:#ffdfc7;color:#381d12}main{position:relative}button{background:#2c1912;color:#fff}article{padding:18px 0;position:relative;z-index:1}h1{font-weight:730}img{width:100%;border-radius:20px}p{margin:14px 0}.swatch{width:28px;height:28px;padding:0;border:3px solid white;outline-offset:2px;margin-right:9px}.chosen{outline:1px solid currentColor}.purchase{display:flex;gap:8px;align-items:center;margin-top:26px}.purchase button{padding:10px 14px}${i === 0 ? '@media(min-width:630px){img{position:absolute;top:0;left:0;height:100%;object-fit:cover;border-radius:0}article{padding-top:13vh;width:45%}}' : i === 1 ? '@media(min-width:620px){section{display:grid;grid-template-columns:1fr 1fr;align-items:center;gap:30px}}' : 'img{height:44vh;object-fit:cover}'}`
    content = `<header>SONO® <small>Studio 01</small></header><section><img id="product" src="${img}" alt="헤드폰"><article><div class="tiny">Wireless headphones</div><h1 data-idk="headline">Sound<br>in color.</h1><p>${i === 1 ? '한 번 충전으로 36시간 · 240g' : '하루의 리듬에 색을 입히세요.'}</p><div><button class="swatch chosen" aria-label="오렌지" style="background:#ed691f"></button><button class="swatch" aria-label="그린" style="background:#2bad70"></button><button class="swatch" aria-label="블루" style="background:#376ce1"></button></div><div class="purchase">${i === 1 ? '<button id="dec">−</button><b id="amount">1</b><button id="inc">+</button>' : ''}<button id="add" data-idk="purchase">선택하기</button></div><div id="notes" aria-live="polite"></div></article></section>`
    script = `let color='오렌지',amountN=1;document.querySelectorAll('.swatch').forEach((b,k)=>b.onclick=()=>{color=b.ariaLabel;product.style.filter='hue-rotate('+[0,115,208][k]+'deg)';document.querySelectorAll('.swatch').forEach(x=>x.classList.remove('chosen'));b.classList.add('chosen');notes.textContent=color})
 if(document.querySelector('#dec')){dec.onclick=()=>{amountN=Math.max(1,amountN-1);amount.textContent=amountN};inc.onclick=()=>amount.textContent=++amountN}
 add.onclick=()=>{notes.textContent=color+' · '+amountN+'개 · '+(249000*amountN).toLocaleString('ko-KR')+'원 선택됨'}`
  }
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${kind}</title><style>${css + style}</style></head><body><div id="alt"></div><main>${content}</main><script>${script}
 window.addEventListener('message',e=>{if(e.data?.type!=='idk:state')return;const state=e.data.state;const alt={error:'연결에 실패했습니다. 다시 시도하세요.',loading:'불러오는 중…',empty:'아직 추가된 항목이 없습니다.'}[state];document.querySelector('#alt').textContent=alt||'';document.body.classList.toggle('alt',!!alt);document.body.classList.toggle('long',state==='long')})
 </script></body></html>`
}
