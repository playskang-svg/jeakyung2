// 메일 편집기 글꼴. 웹글꼴은 모두 무료(OFL) 한글 글꼴: 구글 폰트 + 프리텐다드(jsDelivr).
// 받는 쪽 메일 프로그램이 웹글꼴을 지원하지 않으면(Gmail·Outlook 등) 뒤에 적은 기본 글꼴로 보인다.
const G = (family) => ({ google: family });
const fallbackSans = "'Malgun Gothic', '맑은 고딕', sans-serif";
const fallbackSerif = "Batang, '바탕', serif";

export const FONT_GROUPS = [
  ['기본 글꼴', [
    ['맑은 고딕 (기본)', ''],
    ['굴림', "Gulim, '굴림', sans-serif"],
    ['돋움', "Dotum, '돋움', sans-serif"],
    ['바탕', fallbackSerif],
    ['궁서', "Gungsuh, '궁서', serif"],
  ]],
  ['깔끔한 웹글꼴', [
    ['프리텐다드', `'Pretendard Variable', Pretendard, ${fallbackSans}`, { pretendard: true }],
    ['본고딕(Noto Sans KR)', `'Noto Sans KR', ${fallbackSans}`, G('Noto+Sans+KR:wght@400;700')],
    ['본명조(Noto Serif KR)', `'Noto Serif KR', ${fallbackSerif}`, G('Noto+Serif+KR:wght@400;700')],
    ['나눔고딕', `'Nanum Gothic', '나눔고딕', ${fallbackSans}`, G('Nanum+Gothic:wght@400;700')],
    ['나눔명조', `'Nanum Myeongjo', '나눔명조', ${fallbackSerif}`, G('Nanum+Myeongjo:wght@400;700')],
    ['나눔고딕코딩', `'Nanum Gothic Coding', monospace`, G('Nanum+Gothic+Coding:wght@400;700')],
    ['고운돋움', `'Gowun Dodum', ${fallbackSans}`, G('Gowun+Dodum')],
    ['고운바탕', `'Gowun Batang', ${fallbackSerif}`, G('Gowun+Batang:wght@400;700')],
    ['IBM 플렉스 산스', `'IBM Plex Sans KR', ${fallbackSans}`, G('IBM+Plex+Sans+KR:wght@400;700')],
    ['고딕 A1', `'Gothic A1', ${fallbackSans}`, G('Gothic+A1:wght@400;700')],
    ['함렛', `Hahmlet, ${fallbackSerif}`, G('Hahmlet:wght@400;700')],
    ['송명', `'Song Myung', ${fallbackSerif}`, G('Song+Myung')],
    ['해바라기', `Sunflower, ${fallbackSans}`, G('Sunflower:wght@300;700')],
    ['오르빗', `Orbit, ${fallbackSans}`, G('Orbit')],
  ]],
  ['제목·강조용', [
    ['검은고딕', `'Black Han Sans', ${fallbackSans}`, G('Black+Han+Sans')],
    ['도현', `'Do Hyeon', ${fallbackSans}`, G('Do+Hyeon')],
    ['주아', `Jua, ${fallbackSans}`, G('Jua')],
    ['구기', `Gugi, ${fallbackSans}`, G('Gugi')],
    ['연성', `'Yeon Sung', ${fallbackSans}`, G('Yeon+Sung')],
    ['스타일리시', `Stylish, ${fallbackSans}`, G('Stylish')],
    ['동글', `Dongle, ${fallbackSans}`, G('Dongle:wght@400;700')],
    ['디필리아', `Diphylleia, ${fallbackSerif}`, G('Diphylleia')],
    ['흑백사진', `'Black And White Picture', ${fallbackSans}`, G('Black+And+White+Picture')],
  ]],
  ['손글씨·개성', [
    ['나눔손글씨 펜', `'Nanum Pen Script', ${fallbackSans}`, G('Nanum+Pen+Script')],
    ['나눔손글씨 붓', `'Nanum Brush Script', ${fallbackSans}`, G('Nanum+Brush+Script')],
    ['개구', `Gaegu, ${fallbackSans}`, G('Gaegu:wght@400;700')],
    ['감자꽃', `'Gamja Flower', ${fallbackSans}`, G('Gamja+Flower')],
    ['하이멜로디', `'Hi Melody', ${fallbackSans}`, G('Hi+Melody')],
    ['푸어스토리', `'Poor Story', ${fallbackSans}`, G('Poor+Story')],
    ['싱글데이', `'Single Day', ${fallbackSans}`, G('Single+Day')],
    ['귀여운 글꼴', `'Cute Font', ${fallbackSans}`, G('Cute+Font')],
    ['기랑해랑', `'Kirang Haerang', ${fallbackSans}`, G('Kirang+Haerang')],
    ['독도', `Dokdo, ${fallbackSans}`, G('Dokdo')],
    ['동해독도', `'East Sea Dokdo', ${fallbackSans}`, G('East+Sea+Dokdo')],
  ]],
  ['영문', [
    ['Arial', 'Arial, Helvetica, sans-serif'],
    ['Verdana', 'Verdana, sans-serif'],
    ['Tahoma', 'Tahoma, sans-serif'],
    ['Georgia', 'Georgia, serif'],
    ['Times New Roman', "'Times New Roman', serif"],
    ['Courier New', "'Courier New', monospace"],
  ]],
];

export const FONTS = FONT_GROUPS.flatMap(([, list]) => list);
const PRETENDARD_CSS = 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css';
const googleUrl = (families) => `https://fonts.googleapis.com/css2?${families.map((f) => `family=${f}`).join('&')}&display=swap`;
export const ALL_FONTS_CSS = [googleUrl(FONTS.filter((f) => f[2]?.google).map((f) => f[2].google)), PRETENDARD_CSS];

// 편집기·읽기 화면에서 웹글꼴을 한 번만 불러온다(쓰는 글자만 받아 오므로 가볍다).
export function ensureWebFonts(doc = document) {
  if (doc.getElementById('gw-mail-webfonts')) return;
  ALL_FONTS_CSS.forEach((href, i) => {
    const link = doc.createElement('link');
    link.rel = 'stylesheet'; link.href = href;
    if (i === 0) link.id = 'gw-mail-webfonts';
    doc.head.appendChild(link);
  });
}

// 보내는 메일에 실제로 쓴 웹글꼴만 @import 로 붙인다(지원하는 메일 프로그램에서는 그 글꼴로 보인다).
export function fontImportsFor(html) {
  const used = FONTS.filter((f) => f[2] && f[1] && html.includes(f[1].split(',')[0].replace(/'/g, '').trim()));
  if (!used.length) return '';
  const google = used.filter((f) => f[2].google).map((f) => f[2].google);
  const urls = [google.length ? googleUrl(google) : null, used.some((f) => f[2].pretendard) ? PRETENDARD_CSS : null].filter(Boolean);
  return `<style type="text/css">${urls.map((u) => `@import url('${u}');`).join('')}</style>`;
}
