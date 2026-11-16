import { requireSupabase } from '../lib/supabase.js';

// 명함은 서버(본인 계정)에 저장한다. 값이 없으면 null.
export async function getMyBusinessCard() {
  const { data, error } = await requireSupabase().rpc('get_my_business_card');
  if (error) throw error;
  return data ?? null;
}

export async function saveMyBusinessCard(card) {
  const { error } = await requireSupabase().rpc('save_my_business_card', { p_card: card });
  if (error) throw error;
}
