import { http } from '#lib/http.ts';

export type Scope = { businessId: string; branchId: string };
export type Business = Scope & { name: string };
export type Branch = { branchId: string; name: string };

export const options = (businessId: string, branchId: string) => ({
  headers: { 'X-Business-Id': businessId, 'X-Branch-Id': branchId }
});

export function deviceKey(userId: string, businessId: string, branchId: string) {
  return ['kantu.device', userId, businessId, branchId].join(':');
}

export function remember(userId: string, scope: Scope) {
  sessionStorage.setItem('scope:' + userId, JSON.stringify(scope));
}

export async function selection(userId: string, signal?: AbortSignal) {
  const businesses = (await http<{ items: Business[] }>('/businesses', undefined, { signal })).items;
  let saved: Partial<Scope> | null;
  try {
    saved = JSON.parse(sessionStorage.getItem('scope:' + userId) ?? '{}');
  } catch {
    saved = null;
  }
  const business = businesses.find(item => item.businessId === saved?.businessId) ?? businesses[0];
  const branches = business ? (await http<{ items: Branch[] }>('/branches', undefined,
    { ...options(business.businessId, business.branchId), signal })).items : [];
  const branch = branches.find(item => item.branchId === saved?.branchId)
    ?? branches.find(item => item.branchId === business.branchId);
  signal?.throwIfAborted();
  if (branch) remember(userId, { businessId: business.businessId, branchId: branch.branchId });
  return { businesses, business, branches, branch };
}
