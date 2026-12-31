import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { ApiClient,type RequestContext } from './client';
import { orgPath } from './organizations';
import { clientSchema,clientDocumentSchema,projectSchema } from './resource-schemas';
import type { ClientPayload } from './generated';
import { useAuth } from '../auth/provider';
import { useWorkspace } from '../app/workspace-context';
import { queryKey } from '../auth/session';
export const clientsApi={
 search:(api:ApiClient,context:RequestContext,query:{q?:string;match_words?:boolean;exact_name?:string;id?:number;ids?:string;limit?:number;offset?:number;archived?:boolean;include_archived?:boolean;exclude_walk_in?:boolean;status?:string;sort?:string;desc?:boolean},signal?:AbortSignal)=>api.request(`${orgPath(context)}/clients/search`,{context,signal,query,schema:z.object({data:z.array(clientSchema),total:z.number().int(),limit:z.number().int(),offset:z.number().int()})}),
 list:(api:ApiClient,context:RequestContext,signal?:AbortSignal)=>api.request(`${orgPath(context)}/clients`,{context,signal,schema:z.array(clientSchema)}),
 save:(api:ApiClient,context:RequestContext,body:ClientPayload,id?:number,idempotencyKey?:string)=>api.request(`${orgPath(context)}/clients${id===undefined?'':`/${id}`}`,{context,method:id===undefined?'POST':'PUT',body,idempotencyKey:id===undefined?idempotencyKey:undefined,schema:clientSchema}),
 remove:(api:ApiClient,context:RequestContext,id:number)=>api.request(`${orgPath(context)}/clients/${id}`,{context,method:'DELETE',response:'void'}),
 archive:(api:ApiClient,context:RequestContext,id:number)=>api.request(`${orgPath(context)}/clients/${id}/archive`,{context,method:'POST',schema:clientSchema}),
 restore:(api:ApiClient,context:RequestContext,id:number)=>api.request(`${orgPath(context)}/clients/${id}/restore`,{context,method:'POST',schema:clientSchema}),
 overview:(api:ApiClient,context:RequestContext,id:number,signal?:AbortSignal)=>api.request(`${orgPath(context)}/clients/${id}/overview`,{context,signal,schema:z.object({client:clientSchema,projects:z.array(projectSchema),documents:z.array(clientDocumentSchema)})}),
 documents:(api:ApiClient,context:RequestContext,clientId:number,kind:'quote'|'invoice',signal?:AbortSignal)=>api.request(`${orgPath(context)}/documents`,{context,signal,query:{client_id:clientId,kind},schema:z.array(clientDocumentSchema)}),
};

/**
 * One customer (credit days, display name) without loading the whole client list. There is no single-client route, so
 * this reads the client's overview and keeps its `client`. The key sits under "clients", so saving a client refreshes it.
 */
export function useClient(id: number | null, enabled = true) {
  const { store } = useAuth();
  const { context } = useWorkspace();
  return useQuery({
    queryKey: queryKey(context, "clients", "one", id ?? 0),
    queryFn: async ({ signal }) =>
      (await clientsApi.overview(store.api, context, id ?? 0, signal)).client,
    enabled: enabled && id !== null && Number.isSafeInteger(id),
    staleTime: 30_000,
    retry: false,
  });
}
