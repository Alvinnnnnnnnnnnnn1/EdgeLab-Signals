import{intelligenceWorker}from'../src/daily-intelligence/worker.ts';
const plan=process.argv[2];if(!plan)throw Error('PRIVATE_INTELLIGENCE_PLAN_REQUIRED');const controller=new AbortController();process.once('SIGTERM',()=>controller.abort());process.once('SIGINT',()=>controller.abort());await intelligenceWorker(plan,controller.signal);
