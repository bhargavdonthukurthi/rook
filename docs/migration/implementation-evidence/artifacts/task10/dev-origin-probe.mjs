// Run from frontend with Node24. Local Vite only; does not execute application JS or contact backend.
import { spawn } from "node:child_process";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
let primary, contender;
const launch = () => {
 const child = spawn("pnpm", ["dev", "--host", "localhost"], { detached:true, stdio:["ignore", "pipe", "pipe"] });
 child.output="";
 child.stdout.on("data", data => child.output+=data);
 child.stderr.on("data", data => child.output+=data);
 return child;
};
try {
 primary=launch();
 let ready=false;
 for (let i=0;i<100;i++) {
  if (primary.exitCode!==null) throw Error(`Vite failed: ${primary.output}`);
  if (primary.output.includes("http://localhost:3000/")) {
   const response=await fetch("http://localhost:3000/");
   const html=await response.text();
   if (response.status===200 && html.includes("/@vite/client")) { ready=true; break; }
  }
  await delay(100);
 }
 if (!ready) throw Error(`No default localhost3000 readiness: ${primary.output}`);
 contender=launch();
 const code=await new Promise(resolve => contender.once("exit", resolve));
 if (code===0 || !contender.output.includes("Port 3000 is already in use")) throw Error(`Strict-port probe failed: ${code} ${contender.output}`);
 console.log(JSON.stringify({ defaultOrigin:"http://localhost:3000", status:200, actualViteHTML:true, occupiedPortExit:code, occupiedPortMessage:contender.output, backendStarted:false, applicationJSExecuted:false }, null, 2));
} finally {
 for (const child of [contender,primary]) if (child?.pid) { try { process.kill(-child.pid,"SIGTERM"); } catch {} }
}
