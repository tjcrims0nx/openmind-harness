// The main process independently enforces 256 checkpoint messages. Reserve
// space before sending for both the request and a complete or partial reply.
export function canAppendDesktopExchange(count:number):boolean {
 return Number.isSafeInteger(count)&&count>=0&&count+2<=256;
}

// Both current provider paths cap returned text at 20,000 characters. Leave
// room for the largest supported reply plus an 8,000 character editable draft,
// including a failed/incomplete turn whose submitted text is restored as draft.
// 'input' is the prospective recovery transcript with the new user message
// (attachment filenames only) already included.
export function canReserveDesktopReply(input:readonly {content:string}[]):boolean {
 if(input.length>=256)return false;
 let total=20000+8000;
 for(const message of input){
  if(message.content.length>128000)return false;
  total+=message.content.length;
  if(total>1000000)return false;
 }
 return true;
}

export type PrivacyAction='retry-restore'|'enable'|'disable'|'delete-all'|'new'|'open'|'delete';
// Enabling a checkpoint or deleting a different saved chat does not replace
// the current conversation, even though the result contains its disk snapshot.
export function preservesLiveChat(action:PrivacyAction,id:string|null,activeId:string):boolean {
 return action==='enable'||(action==='delete'&&id!==activeId);
}
// Unsent files remain memory-only and are not represented in a disk snapshot.
// Do not switch chats while there is an unfinished or unsent local selection.
export function attachmentTransitionNotice(readingFiles:boolean,fileCount:number):string {
 if(readingFiles)return 'Wait for attachment selection to finish before switching chats.';
 if(fileCount>0)return 'Send the draft or remove its unsent attachments before switching chats.';
 return '';
}
