export declare function approvedOrigin(value: unknown):string;
export declare function parseCustomOrigins(raw:unknown):string[];
export declare function customEndpoint(raw:unknown, origins:string[]):string;
export declare const validCustomModel:(value:unknown)=>boolean;
export declare const validBearer:(value:unknown)=>boolean;
export type CustomProviderConfig={endpoint:string;model:string;key:string};
export declare function sendCustomChat(config:CustomProviderConfig,messages:{role:string;content:string;attachments?:unknown[]}[],origins:string[],signal:AbortSignal,fetcher?:typeof fetch):Promise<{text:string;model:string}>;

export declare const ANTHROPIC_ENDPOINT:string;
export declare const ANTHROPIC_PROVIDER:string;
export declare const ANTHROPIC_MODELS:readonly string[];
export declare function anthropicEndpoint(raw:unknown):string;
export declare const validAnthropicModel:(value:unknown)=>boolean;
