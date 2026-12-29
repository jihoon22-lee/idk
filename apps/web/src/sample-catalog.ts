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

export const trend =
  'M0 142 L14 126 29 133 43 100 56 104 73 77 87 96 101 91 112 114 131 116 146 90 163 84 184 47 199 62 215 51 225 61 241 37 253 40 269 15 281 21 300 7'
