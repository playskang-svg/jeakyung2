import { fileURLToPath, URL } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const projectRoot = fileURLToPath(new URL('.', import.meta.url));

const preserveLegacyScript = {
  name: 'preserve-legacy-script',
  transformIndexHtml: {
    order: 'pre',
    handler(html) {
      return html.replace(
        /<script src="((?:\.\.\/)?js\/main\.js)"><\/script>/g,
        '<script type="module" src="$1"></script>',
      );
    },
  },
};

function useGroupwareFallback(middlewares) {
  middlewares.use((request, _response, next) => {
    const [pathname, query = ''] = (request.url || '').split('?');
    const isGroupwareRoute = pathname === '/groupware'
      || pathname === '/groupware/'
      || (pathname.startsWith('/groupware/') && !pathname.split('/').at(-1).includes('.'));

    if (isGroupwareRoute) {
      request.url = `/groupware/index.html${query ? `?${query}` : ''}`;
    }

    next();
  });
}

const groupwareSpaFallback = {
  name: 'groupware-spa-fallback',
  configureServer(server) {
    useGroupwareFallback(server.middlewares);
  },
  configurePreviewServer(server) {
    useGroupwareFallback(server.middlewares);
  },
};


// 그룹웨어는 이제 같은 Worker 의 /api/gw 를 쓰므로 VITE_SUPABASE_* 없이도 빌드·로그인이 된다.
// 아직 src/shared/supabaseAnon.js(공개 사이트의 기사·팝업 조회)만 이 값을 읽는다. 없으면 그 부분만 비어 보이니 경고만 하고 빌드는 막지 않는다.
function checkSupabaseEnv(mode) {
  const env = loadEnv(mode, projectRoot, 'VITE_');
  const missing = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY'].filter((key) => !env[key]?.trim());
  if (missing.length === 0) return;
  console.warn(`[vite] ${missing.join(', ')} 없음 — 공개 사이트의 기사/팝업 조회(shared/supabaseAnon.js)는 비활성입니다. 그룹웨어에는 영향 없음.`);
}

export default defineConfig(({ command, mode }) => {
  checkSupabaseEnv(mode);
  return {
    plugins: [groupwareSpaFallback, preserveLegacyScript, react()],
    publicDir: 'static',
    build: {
      // esbuild의 CSS 최적화는 타깃이 최신이면 미디어쿼리를 Level 4 range 문법으로
      // 축약한다(@media (max-width: 1023px) → @media (width<=1023px)).
      // 이 문법은 Safari 16.4+ 에서만 인식되므로 그 이전 iOS 기기에서는 반응형
      // 스타일이 통째로 무시되어 모바일에서도 데스크톱 레이아웃이 그대로 나온다.
      // 타깃을 낮춰 range 문법 자체가 생성되지 않게 한다.
      cssTarget: ['chrome87', 'edge88', 'firefox78', 'safari14'],
      rollupOptions: {
        input: {
          home: fileURLToPath(new URL('index.html', import.meta.url)),
          privacy: fileURLToPath(new URL('privacy/index.html', import.meta.url)),
          news: fileURLToPath(new URL('news/index.html', import.meta.url)),
          // 'services' 로 두면 src/public-site/data/services.js 가 만드는
          // 공유 청크(services-해시.js)와 진입점 청크의 이름이 똑같아진다.
          // 둘 다 같은 접두사를 쓰면 sync-build.mjs 가 둘 중 하나를 조용히
          // 잘못 골라 실제로는 빈 데이터 모듈을 페이지 스크립트로 심어 버린다
          // (2026-09 서비스 페이지 백지 사고). 진입점 이름을 다르게 둬 겹치지
          // 않게 한다.
          servicesPage: fileURLToPath(new URL('services/index.html', import.meta.url)),
          boardPage: fileURLToPath(new URL('board/index.html', import.meta.url)),
          groupware: fileURLToPath(new URL('groupware/index.html', import.meta.url)),
        },
      },
    },
      server: {
        fs: {
          strict: true,
          allow: [projectRoot],
        },
      },
  };
});
