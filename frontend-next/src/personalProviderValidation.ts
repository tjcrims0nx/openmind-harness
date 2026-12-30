import {customChatURL} from '../../lib/personal-endpoint.mjs';
export function approvedPersonalEndpoint(provider:{id?:string;approvedEndpoints:readonly string[]},url:string){
 if(provider.id==='custom')return Boolean(customChatURL(url));
 return Array.isArray(provider.approvedEndpoints)&&provider.approvedEndpoints.includes(url);
}
export const personalId=(id:string)=>'personal:'+id;
export function validPersonalModel(id:unknown,provider:string){
 return typeof id==='string'&&id.length>0&&id.length<=96&&/^[a-zA-Z0-9]/.test(id)&&!/[^a-zA-Z0-9._:/-]/.test(id)&&
  id.split('/').every(part=>part&&part!=='.'&&part!=='..')&&
  (provider!=='gemini'||!/[^a-zA-Z0-9._-]/.test(id));
}
export function personalFailure(error:unknown,discovery=false){
 // Show only fixed, nonsecret failure categories; never reflect a raw IPC error.
 const message=error instanceof Error?error.message:'';
 if(discovery){
  const catalogMessages=[
   'The provider did not accept its configured credential.',
   'The credential does not have permission to list models.',
   'This endpoint did not provide a model catalog.',
   'The provider is busy or rate-limited. Retry discovery later.',
   'Model discovery timed out.',
   'Could not reach the provider catalog.',
   'The provider returned an unreadable or oversized model list.',
   'Discovery stopped or timed out.'
  ];
  const safe=catalogMessages.find(text=>message.endsWith(text)||message.endsWith(text+' Your selection has not changed.'));
  return (safe??'Could not list models for this provider.')+' Your selection is unchanged.';
 }
 if(message.endsWith('Provider temporarily unavailable (HTTP 503). Retry this model later. No automatic retry or model switch.'))return 'Provider temporarily unavailable (HTTP 503). Retry this model later. No automatic retry or model switch.';
 if(message.endsWith('Provider rate limit or quota reached (HTTP 429). Check quota before retrying this model.'))return 'Provider rate-limited (HTTP 429). Check quota before retrying this model.';
 const status=/Provider request failed \(HTTP ([1-5][0-9][0-9])\)\.$/.exec(message)?.[1];
 if(status==='401')return 'Provider did not accept the personal API key (HTTP 401).';
 if(status==='403')return 'Provider denied access to the selected model (HTTP 403).';
 if(status==='404')return 'Provider could not find this endpoint or model (HTTP 404). Check the model ID in Settings.';
 if(status==='429'||status==='503')return 'Provider busy or rate-limited (HTTP '+status+'). Retry this model later.';
 if(status)return 'Personal provider request failed (HTTP '+status+').';
 return 'Personal reply could not complete. Verify the connection and selected model in Settings.';
}
