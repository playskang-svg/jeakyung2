export const WORK_SYSTEM_URL = '/groupware/';
export const CONSULTATION_URL = 'https://pf.kakao.com/_xgrFxhn/chat';

export const navigationByPage = {
  home: [
    { href: '#about', label: '회사 소개' },
    { href: 'news/', label: '소식/정보' },
    { href: '#services', label: '서비스' },
    { href: '#audience', label: '고객별 안내' },
    { href: '#guide', label: '상담 준비' },
    { href: '#location', label: '찾아오시는 길' },
    { href: '#faq', label: 'FAQ' },
    { href: 'board/', label: '게시판' },
  ],
  privacy: [
    { href: '../#about', label: '회사 소개' },
    { href: '../news/', label: '소식/정보' },
    { href: '../#services', label: '서비스' },
    { href: '../#location', label: '찾아오시는 길' },
    { href: '../#faq', label: 'FAQ' },
    { href: '../board/', label: '게시판' },
  ],
  news: [
    { href: '../#about', label: '회사 소개' },
    { href: './', label: '소식/정보' },
    { href: '../#services', label: '서비스' },
    { href: '../#location', label: '찾아오시는 길' },
    { href: '../#faq', label: 'FAQ' },
    { href: '../board/', label: '게시판' },
  ],
  // 게시판은 /board/<slug>/ 처럼 한 단계 더 깊은 주소에서도 열리므로 절대 경로를 쓴다.
  board: [
    { href: '/#about', label: '회사 소개' },
    { href: '/news/', label: '소식/정보' },
    { href: '/#services', label: '서비스' },
    { href: '/#location', label: '찾아오시는 길' },
    { href: '/#faq', label: 'FAQ' },
    { href: '/board/', label: '게시판' },
  ],
  services: [
    { href: '../#about', label: '회사 소개' },
    { href: '../news/', label: '소식/정보' },
    { href: '../#services', label: '서비스' },
    { href: '../#location', label: '찾아오시는 길' },
    { href: '../#faq', label: 'FAQ' },
    { href: '../board/', label: '게시판' },
  ],
};

export const footerLinksByPage = {
  home: {
    home: '#top',
    about: '#about',
    services: '#services',
    location: '#location',
    guide: '#guide',
    faq: '#faq',
    privacy: 'privacy/',
  },
  privacy: {
    home: '../',
    about: '../#about',
    services: '../#services',
    location: '../#location',
    guide: '../#guide',
    faq: '../#faq',
    privacy: './',
  },
  news: {
    home: '../',
    about: '../#about',
    services: '../#services',
    location: '../#location',
    guide: '../#guide',
    faq: '../#faq',
    privacy: '../privacy/',
  },
  board: {
    home: '/',
    about: '/#about',
    services: '/#services',
    location: '/#location',
    guide: '/#guide',
    faq: '/#faq',
    privacy: '/privacy/',
  },
  services: {
    home: '../',
    about: '../#about',
    services: '../#services',
    location: '../#location',
    guide: '../#guide',
    faq: '../#faq',
    privacy: '../privacy/',
  },
};
