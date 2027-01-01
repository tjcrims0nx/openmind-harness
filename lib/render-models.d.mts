export function modelReceipt(reported:unknown,requested:string):string;
export class CatalogError extends Error{constructor(status:number);status:number;}
export function listCustomModels(endpoint:string,origins:string[],key:string,signal:AbortSignal,fetcher?:typeof fetch):Promise<{models:string[];partial:boolean}>;
