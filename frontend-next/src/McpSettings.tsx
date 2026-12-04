import {useState} from 'react';

type Tool = {name:string; description:string; inputSchema:{properties?:Record<string, unknown>}};
type Reply = {tools?:Tool[]; content?:{type:string; text?:string}[]; isError?:boolean};

async function request(method:string, params:unknown):Promise<Reply> {
  const session = await fetch('/api/session', {cache:'no-store'});
  if (!session.ok) throw new Error('Dashboard session unavailable.');
  const {csrf} = await session.json();
  const response = await fetch('/mcp', {
    method:'POST', headers:{'Content-Type':'application/json','X-OMH-CSRF':csrf},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),
  });
  if (!response.ok) throw new Error('MCP request failed (HTTP '+response.status+').');
  const reply = await response.json();
  if (reply.error) throw new Error(reply.error.message);
  return reply.result;
}

export function McpSettings() {
  const [tools,setTools] = useState<Tool[]>([]);
  const [name,setName] = useState('');
  const [args,setArgs] = useState('{}');
  const [output,setOutput] = useState('');
  const [busy,setBusy] = useState(false);
  const [credential,setCredential] = useState('');
  async function clientToken(create:boolean) {
    setBusy(true);
    setCredential('');
    try {
      const session=await fetch('/api/session');
      const {csrf}=await session.json();
      const response=await fetch('/api/mcp/client-token',{method:create?'POST':'DELETE',headers:{'X-OMH-CSRF':csrf}});
      if (!response.ok) throw new Error('Could not update the client token.');
      const data=await response.json();
      setCredential(data.token ?? '');
      setOutput(create?'New token is active until revoked or the runtime exits.':'Session client token revoked.');
    } catch (error) {
      setOutput(error instanceof Error?error.message:'Client token request failed.');
    } finally {
      setBusy(false);
    }
  }
  const tool = tools.find(item=>item.name===name);

  async function act(list:boolean) {
    setBusy(true);
    setOutput('');
    try {
      if (list) {
        const {tools:available=[]} = await request('tools/list',{});
        setTools(available);
        setName(available[0]?.name ?? '');
        setArgs('{}');
      } else {
        const reply = await request('tools/call',{name,arguments:JSON.parse(args)});
        const text = reply.content?.map(item=>item.text).join('\n') ?? '';
        setOutput(reply.isError ? 'Tool error: '+text : text);
      }
    } catch (error) {
      setOutput(error instanceof Error ? error.message : 'MCP request failed.');
    } finally {
      setBusy(false);
    }
  }

  return <section>
    <h3>MCP access</h3>
    <p>Local endpoint <code>{location.origin}/mcp</code></p>
    <details>
      <summary>Plugin client credentials</summary>
      <p>Use this endpoint and a bearer token in your local MCP client. Creating a token replaces the previous session token.</p>
      <button disabled={busy} onClick={()=>void clientToken(true)}>Create client token</button>
      <button disabled={busy} onClick={()=>void clientToken(false)}>Revoke client token</button>
      {credential && <label>Session token<input readOnly type="password" value={credential} onFocus={event=>event.target.select()}/></label>}
    </details>
    <button disabled={busy} onClick={()=>void act(true)}>{tools.length?'Refresh tools':'List MCP tools'}</button>
    {tool && <>
      <label>Tool<select value={name} disabled={busy} onChange={event=>{
        setName(event.target.value); setArgs('{}'); setOutput('');
      }}>{tools.map(item=><option key={item.name}>{item.name}</option>)}</select></label>
      <p>{tool.description}</p>
      {Object.keys(tool.inputSchema.properties ?? {}).length>0 && <>
        <details><summary>Argument schema</summary><pre>{JSON.stringify(tool.inputSchema,null,2)}</pre></details>
        <label>Arguments (JSON)<textarea value={args} disabled={busy} onChange={event=>setArgs(event.target.value)}/></label>
      </>}
      <button disabled={busy} onClick={()=>void act(false)}>Run tool</button>
    </>}
    {output && <pre role="status" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{output}</pre>}
  </section>;
}
