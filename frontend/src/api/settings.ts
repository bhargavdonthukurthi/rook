import { z } from 'zod';
import { ApiClient,type RequestContext } from './client';
import { orgPath } from './organizations';
import { orgSchema } from './contracts';
import { taxSchema,apiKeySchema,createdKeySchema,scopeSchema,notificationSchema,eventSchema } from './resource-schemas';
import type { OrganizationPayload,TaxRatePayload,ApiKeyPayload } from './generated';
export type BrandingAsset='logo'|'stamp'|'signature'|'letterhead';
export type EventFilters={event_type?:string;created_by_user_id?:number;since?:string;until?:string;limit?:number};
export const settingsApi={
 saveOrganization:(api:ApiClient,context:RequestContext,body:OrganizationPayload)=>api.request(orgPath(context),{context,method:'PUT',body,schema:orgSchema}),
 taxes:(api:ApiClient,context:RequestContext,signal?:AbortSignal)=>api.request(`${orgPath(context)}/tax-rates`,{context,signal,schema:z.array(taxSchema)}),
 archivedTaxes:(api:ApiClient,context:RequestContext)=>api.request(`${orgPath(context)}/tax-rates/archived`,{context,schema:z.array(taxSchema)}),
 archiveTax:(api:ApiClient,context:RequestContext,id:number)=>api.request(`${orgPath(context)}/tax-rates/${id}/archive`,{context,method:'POST',response:'void'}),
 restoreTax:(api:ApiClient,context:RequestContext,id:number)=>api.request(`${orgPath(context)}/tax-rates/${id}/restore`,{context,method:'POST',response:'void'}),
 saveTax:(api:ApiClient,context:RequestContext,body:TaxRatePayload,id?:number)=>api.request(`${orgPath(context)}/tax-rates${id===undefined?'':`/${id}`}`,{context,method:id===undefined?'POST':'PUT',body,schema:taxSchema}),
 removeTax:(api:ApiClient,context:RequestContext,id:number)=>api.request(`${orgPath(context)}/tax-rates/${id}`,{context,method:'DELETE',response:'void'}),
 uploadBranding:(api:ApiClient,context:RequestContext,asset:BrandingAsset,file:File)=>{ const body=new FormData();body.append('file',file);return api.request(`${orgPath(context)}/branding/${asset}`,{context,method:'POST',body,schema:orgSchema}); },
 scopes:(api:ApiClient,context:RequestContext,signal?:AbortSignal)=>api.request(`${orgPath(context)}/api-keys/scopes`,{context,signal,schema:z.array(scopeSchema)}),
 keys:(api:ApiClient,context:RequestContext,signal?:AbortSignal)=>api.request(`${orgPath(context)}/api-keys`,{context,signal,schema:z.array(apiKeySchema)}),
 createKey:(api:ApiClient,context:RequestContext,body:ApiKeyPayload)=>api.request(`${orgPath(context)}/api-keys`,{context,method:'POST',body,schema:createdKeySchema}),
 revokeKey:(api:ApiClient,context:RequestContext,id:number)=>api.request(`${orgPath(context)}/api-keys/${id}`,{context,method:'DELETE',response:'void'}),
 notifications:(api:ApiClient,context:RequestContext,status:string,signal?:AbortSignal)=>api.request(`${orgPath(context)}/notification-drafts`,{context,signal,query:{status,limit:100},schema:z.array(notificationSchema)}),
 decideNotification:(api:ApiClient,context:RequestContext,id:number,decision:'approve'|'dismiss',options?:{send_email?:boolean})=>api.request(`${orgPath(context)}/notification-drafts/${id}/${decision}`,{context,method:'POST',body:options,schema:notificationSchema}),
 resolveNotificationSend:(api:ApiClient,context:RequestContext,id:number,outcome:'sent'|'not_sent')=>api.request(`${orgPath(context)}/notification-drafts/${id}/resolve-send`,{context,method:'POST',body:{outcome},schema:notificationSchema}),
 events:(api:ApiClient,context:RequestContext,filters:EventFilters,signal?:AbortSignal)=>api.request(`${orgPath(context)}/events`,{context,signal,query:filters,schema:z.array(eventSchema)}),
 export:(api:ApiClient,context:RequestContext,includeFiles:boolean)=>api.request(`${orgPath(context)}/export`,{context,query:{include_files:includeFiles},response:'blob'}),
 exportBundle:(api:ApiClient,context:RequestContext,options?:{datasets?:string[];dateFrom?:string;dateTo?:string;includeFiles?:boolean})=>api.request(`${orgPath(context)}/export/bundle`,{context,query:{datasets:options?.datasets?.length?options.datasets.join(','):'all',date_from:options?.dateFrom||undefined,date_to:options?.dateTo||undefined,include_files:options?.includeFiles??true},response:'blob'}),
 offboard:(api:ApiClient,context:RequestContext,slug:string)=>api.request(orgPath(context),{context,method:'DELETE',query:{confirm:slug},schema:z.object({status:z.string()}).passthrough()}),
};
