import { requireSupabase } from '../lib/supabase.js';

export async function getOrganizationDirectory() {
  const client = requireSupabase();
  const { data, error } = await client.rpc('get_organization_directory');
  if (error) throw error;

  return {
    departments: data?.departments ?? [],
    positions: data?.positions ?? [],
    jobTitles: data?.job_titles ?? [],
    roles: data?.roles ?? [],
  };
}

export async function upsertOrganizationItem({ entity, id, code, name, parentId, sortOrder, isActive }) {
  const client = requireSupabase();
  const { data, error } = await client.rpc('upsert_organization_item', {
    p_entity: entity,
    p_id: id || null,
    p_code: code,
    p_name: name,
    p_parent_id: parentId || null,
    p_sort_order: Number(sortOrder) || 0,
    p_is_active: Boolean(isActive),
  });
  if (error) throw error;
  return data;
}
