import { z } from 'zod';
import { ApiClient,type RequestContext } from './client';
import { orgPath } from './organizations';
import { clientSchema,clientDocumentSchema,projectSchema } from './resource-schemas';
import type { ClientPayload } from './generated';
export const clientsApi={
 list:(api:ApiClient,context:RequestContext,signal?:AbortSignal)=>api.request(`${orgPath(context)}/clients`,{context,signal,schema:z.array(clientSchema)}),
 save:(api:ApiClient,context:RequestContext,body:ClientPayload,id?:number)=>api.request(`${orgPath(context)}/clients${id===undefined?'':`/${id}`}`,{context,method:id===undefined?'POST':'PUT',body,schema:clientSchema}),
 remove:(api:ApiClient,context:RequestContext,id:number)=>api.request(`${orgPath(context)}/clients/${id}`,{context,method:'DELETE',response:'void'}),
 overview:(api:ApiClient,context:RequestContext,id:number,signal?:AbortSignal)=>api.request(`${orgPath(context)}/clients/${id}/overview`,{context,signal,schema:z.object({client:clientSchema,projects:z.array(projectSchema),documents:z.array(clientDocumentSchema)})}),
 documents:(api:ApiClient,context:RequestContext,clientId:number,kind:'quote'|'invoice',signal?:AbortSignal)=>api.request(`${orgPath(context)}/documents`,{context,signal,query:{client_id:clientId,kind},schema:z.array(clientDocumentSchema)}),
};
