# Supabase → Cloudflare(Workers + D1 + R2 + Durable Objects) 이식 규약

대상: `b.jeakyung.com` 에서 단독 동작(Worker 이름 `jeakyung2`). 원본 `jeakyung.com`(Supabase)은 건드리지 않는다.
**Cloudflare 무료 플랜 기준**: Worker 압축 3MB, 요청당 CPU 10ms, 하루 요청 10만, D1 쓰기 하루 10만 행. 무거운 라이브러리(번들 크기)·CPU 많이 쓰는 코드·불필요한 쓰기를 피한다.

## 구조
- `worker.js` → `/api/gw/*` 를 `api/index.js` 의 `handleApi` 로 넘긴다.
- `api/lib/{router,http,db,auth,rpc}.js` 공용 기반(이미 있음, 읽고 쓴다). 필요하면 **추가**는 가능하지만 기존 시그니처는 바꾸지 않는다.
- `api/routes/<domain>.js` 각자 담당 파일에서 `export function register(router)` 안에 `router.add(...)` / `rpc(name, fn)` 등록.
- D1 바인딩 `env.DB`, R2 바인딩 `env.FILES`. 스키마는 `d1/migrations/NNNN_name.sql` (번호 대역: identity 0010–0099, boards 0100–0199, approval 0200–0299, portal 0300–0399, realtime 0400–0499). `0001_core.sql` 을 먼저 읽을 것(users/sessions/profiles/departments/positions/job_titles/roles/user_role_assignments/audit_logs).
- 컬럼 규칙: id=TEXT uuid(`uuid()`), 시각=TEXT ISO8601, boolean=INTEGER 0/1, jsonb=TEXT(JSON), 외래키는 선언한다. 원본 Supabase 컬럼명을 그대로 쓴다(데이터 이관·프론트 호환).

## 프론트 호환 방식
프론트 서비스(`source/src/groupware/services/*.js`)는 `supabase.rpc('name', params)` 를 부른다. 이를 `POST /api/gw/rpc/:name` (body=params 그대로, 응답 `{data}` 또는 `{error:{message,code}}`)로 받는 **호환 클라이언트**(`source/src/groupware/lib/supabase.js`, identity 담당이 작성)가 `{data, error}` 형태를 돌려준다. 따라서:
- `rpc` 호출은 서비스 코드를 거의 바꾸지 않고, 서버에 같은 이름·같은 파라미터(`p_...`)·같은 반환 JSON 형태의 핸들러를 `rpc(name, fn)` 으로 구현한다. 반환 형태는 원본 SQL 함수(`source/supabase/migrations/*.sql`)와 프론트 사용처를 읽고 맞춘다.
- `.from('table')...` 직접 조회와 `storage`, `functions.invoke` 호출부는 서비스 코드를 **수정**해 전용 엔드포인트(`router.add`)나 rpc 로 바꾼다. 호환 클라이언트는 `.from()` 을 지원하지 않는다.
- 권한: 원본은 RLS/SECURITY DEFINER 함수가 막았다. 이식하면서 **모든 핸들러에서 서버 코드로 동일 규칙을 강제**한다(`requireUser/requireMember/requireRole` 사용). 클라이언트가 보낸 사용자 id 를 신뢰하지 말고 `ctx.user()` 를 쓴다. 원본 정책(RLS·함수 내부 검사)을 빠짐없이 옮긴다 — 이게 이 이식의 보안 핵심이다.
- 원본 함수가 하던 다중 쓰기는 `batch(env,[stmt...])`(원자적)로 묶는다. 트리거/기본값 로직(updated_at 등)은 핸들러에서 처리한다.

## 파일/이미지
Supabase Storage·Edge Function 은 R2(`env.FILES`) + Worker 엔드포인트로 바꾼다. 업로드는 multipart 로 Worker 에 올리고, 다운로드/미리보기는 로그인 확인 후 R2 에서 스트리밍한다(공개 파일만 예외). 원본의 크기·형식 제한을 그대로 적용한다.

## 데이터 이관 (Supabase 에 있는 그대로)
회원·조직·게시판·글·댓글·결재·첨부 등 **기존 데이터를 같은 id 로 전부** D1/R2 로 옮긴다. 도메인마다 자기 테이블의 이관 코드를 `scripts/migrate/<domain>.mjs` 로 만든다.
- 입력: 환경변수 `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`(터미널에만 설정, 채팅·파일·커밋에 절대 넣지 않는다). REST(`/rest/v1/<table>`, 페이지네이션)와 Storage API 로 읽는다.
- 출력: D1 `INSERT OR REPLACE` SQL 파일(`.wrangler/migrate-out/<domain>.sql`)과 R2 업로드 목록. 같은 스크립트를 여러 번 돌려도 결과가 같아야 한다(멱등).
- 변환 규칙: timestamptz→ISO 문자열, boolean→0/1, jsonb/배열→JSON 문자열, uuid 그대로.
- 비밀번호는 옮기지 않는다(bcrypt). 로그인 시 지연 이관: identity 담당이 `users` 에 `password_hash=''`(미이관) 로 넣고, 첫 로그인에 Worker 가 원본 Supabase(`SUPABASE_URL`, anon key)로 비밀번호를 확인한 뒤 PBKDF2 해시로 저장한다.
- 실제 실행은 사용자가 키를 설정한 뒤에 한다. 지금은 스크립트와 변환 로직을 완성하고, 가짜 샘플 JSON 으로 변환·SQL 생성을 검증한다.

## 검증
- 로컬: `npx wrangler dev` 또는 `wrangler d1 migrations apply DB --local --persist-to .wrangler/state-<도메인>` 로 **각자 별도 persist 경로**를 써서 서로의 로컬 DB 를 건드리지 않는다.
- 새 로직(권한, 결재 상태 전이 등)에는 작은 자체 검증(스크립트/단위 테스트)을 남긴다.
- 배포는 하지 않는다(Cloudflare 인증 대기 중). 커밋도 하지 않는다. 다른 담당 파일은 수정하지 않는다(공유 파일 `worker.js`/`wrangler.jsonc` 는 아래 지정된 담당만, 해당 줄만 Edit).
