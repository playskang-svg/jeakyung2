import { requireSupabase } from '../lib/supabase.js';
import { apiFetch } from '../lib/api.js';
import prepareImageForUpload from '../utils/imagePrepare.js';

// 소식/정보 마이그레이션(202608290001_site_articles.sql)이 아직 적용되지
// 않은 환경에서는 RPC 자체가 없다. 화면이 깨지지 않도록 구분 가능한 메시지로
// 바꿔 던진다. (버튼 박스 서비스와 같은 방식)
const MISSING_MESSAGE = '소식/정보 기능이 아직 데이터베이스에 설치되지 않았습니다. supabase/migrations/202608290001_site_articles.sql을 적용해 주세요.';

async function rpc(name, params = {}) {
  const { data, error } = await requireSupabase().rpc(name, params);
  if (error) {
    if (error.code === 'PGRST202' || /Could not find the function|does not exist/i.test(error.message ?? '')) {
      throw new Error(MISSING_MESSAGE);
    }
    throw error;
  }
  return data;
}

export const getSiteArticleAdminCatalog = () => rpc('get_site_article_admin_catalog')
  .then((data) => data?.articles ?? []);
export const saveSiteArticle = (article) => rpc('manage_site_article', { p_article: article });
export const deleteSiteArticle = (id) => rpc('delete_site_article', { p_id: id });

// 썸네일은 방문자가 로그인 없이 봐야 해서 공개 주소(/api/gw/public-media/…)로 서빙한다.
// 업로드는 관리자만 할 수 있다(서버가 확인한다). 저장된 주소는 사이트 내부 경로라 그대로 thumbnail_url 에 넣으면 된다.
export const uploadButtonThumbnail = (file) => uploadPublicImage(file, 'buttons');
export const uploadSiteArticleThumbnail = (file) => uploadPublicImage(file, 'articles');

async function uploadPublicImage(original, folder) {
  // 휴대폰 사진(HEIC·고용량)은 여기서 JPEG 로 줄여서 서버 규격(5MB)에 맞춘다.
  const file = await prepareImageForUpload(original);
  const form = new FormData();
  form.append('file', file);
  form.append('folder', folder);
  const { data, error } = await apiFetch('/portal/media', { method: 'POST', body: form });
  if (error) throw error;
  return data.url;
}
