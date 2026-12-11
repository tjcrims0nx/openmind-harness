// Dedicated Render entrypoint. Import the server separately for tests.
console.log('Starting OMH Render demo with Node '+process.version);
try{
 const rawPort=process.env.PORT??'10000';
 if(!/^[1-9]\d*$/.test(rawPort)||Number(rawPort)>65535)throw Error('Invalid demo port.');
 const {createDemoServer}=await import('./omh-render-demo-server.mjs');
 const server=await createDemoServer();
 const port=Number(rawPort);
 const host=process.env.RENDER_EXTERNAL_URL?'0.0.0.0':'127.0.0.1';
 server.on('error',error=>{console.error('Demo server failed:',error.code||'listen error');process.exitCode=1;});
 server.listen(port,host,()=>console.log('OMH Render demo listening on port '+port));
}catch(error){
 console.error('Demo configuration or build not ready:',error.message);
 process.exitCode=1;
}
