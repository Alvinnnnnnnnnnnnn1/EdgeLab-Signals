/** Offline archive reader: no production opens, writes, network or outcomes joins. */
import{EvidenceArchive}from'./evidence-archive.mjs';
const[archivePath,sourcePath,table,limitText='20']=process.argv.slice(2),limit=Number(limitText);if(!archivePath||!sourcePath||!table||!Number.isInteger(limit)||limit<1||limit>1000)throw Error('Usage: node read-evidence.mjs ARCHIVE ORIGINAL_SOURCE TABLE LIMIT(1..1000)');
const a=new EvidenceArchive(archivePath,()=>{},true);try{let n=0;for(const row of a.rows(sourcePath,table)){console.log(JSON.stringify(row));if(++n>=limit)break;}}finally{a.close();}
