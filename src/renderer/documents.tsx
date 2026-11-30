import {useContext,useEffect,useImperativeHandle,useRef,useState,type Ref} from 'react';
import {needsWritingTopic,isWritingClarification} from '../shared/writing';
import {SmokeMode} from './smoke-mode';
import {WritingPane,type WritingHandle,type WritingSelection} from './writing-pane';
import {limitGenerationTarget,type Doc,type Fields} from '../shared/documents';
import {TargetWords} from './target-words';
import type {SuggestionInput} from '../main/assistant';
import {call,message} from './api';
import {HistoryRow} from './history-row';
import {Modal} from './modal';
import {generateWriting,useWritingTask,updateWritingTask,writingStale,type WritingRequest} from './writing-task';
import {AssistantModel,assistantSelection} from './assistant-model';

type Recent=Awaited<ReturnType<typeof call<'documents.list'>>>;
type DocumentEditorHandle={rename:(title:string)=>void;flush:()=>Promise<void>};

/** 空段落的 Markdown 占位不算正文；非空内容保持原样以保护选区坐标。 */
function canonicalBody(value:string){return value.replace(/&nbsp;/g,'').trim()?value:'';}

/** 独立历史和命名新建流程；搜索不会改变当前选择。 */
export function Documents({active,select}:{active:string;select:(id:string)=>void}){
 const [query,search]=useState(''),[list,setList]=useState<Recent>([]),[initial,setInitial]=useState<Doc>(),[name,setName]=useState(''),[naming,setNaming]=useState(false),[notice,setNotice]=useState('');
 const [removing,setRemoving]=useState<Recent[number]>(),[deleting,setDeleting]=useState(false);
 const removed=useRef(new Set<string>()),editor=useRef<DocumentEditorHandle>(null);
 const [renaming,setRenaming]=useState<Recent[number]>(),[nameError,setNameError]=useState(false),[savingName,setSavingName]=useState(false);
 const [loaded,setLoaded]=useState(false);
 const noun='文稿';
 const visible=list.filter(d=>d.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
 /** 保留未筛选记录，区分空工作区与搜索无结果。 */
 function updateRow(d:Doc){if(!removed.current.has(d.id))setList(value=>[d,...value.filter(x=>x.id!==d.id)]);}
 /** 两个命名入口共用字段验证。 */
 function beginName(row?:Recent[number]){setNotice('');setNameError(false);setName(row?.title??'');setRenaming(row);setNaming(!row);}
 /** 防止重复提交；当前文稿通过原有保存队列改名。 */
 async function submitName(){if(savingName)return;if(!name.trim()){setNameError(true);return;}setSavingName(true);try{if(renaming){if(renaming.id===active&&editor.current)editor.current.rename(name.trim());else updateRow(await call('documents.rename',{id:renaming.id,title:name}));setRenaming(undefined);}else await create();}catch(e){setNotice(message(e));}finally{setSavingName(false);}}
 /** 指定文稿优先，其次恢复独立写作位置；失效时打开最近编辑的文稿。 */
 useEffect(()=>{let disposed=false;void Promise.all([call('documents.list',{kind:'article',query:''}),call('settings.get',{})]).then(([rows,settings])=>{if(disposed)return;const available=rows.filter(d=>!removed.current.has(d.id));setList(available);setLoaded(true);const id=available.some(d=>d.id===active)?active:available.find(d=>d.id===(settings.lastArticleId||(settings.last==='article'?settings.lastId:'')))?.id??available[0]?.id??'';if(id!==active)select(id);}).catch(e=>{if(!disposed)setNotice(message(e));});return ()=>{disposed=true;};},[active]);
 useEffect(()=>{if(!active)return;let disposed=false;void call('documents.get',{id:active}).then(d=>{if(!disposed){setInitial(d);setNotice('');}}).catch(e=>{if(!disposed)setNotice(message(e));});return ()=>{disposed=true;};},[active]);
 /** 创建成功后打开稳定 ID 对应的记录。 */
 async function create(){const d=await call('documents.create',{kind:'article',title:name});setNaming(false);search('');select(d.id);}
 /** 确认后从历史移除；忽略删除前发出的迟到保存回调。 */
 async function remove(){if(!removing||deleting)return;setDeleting(true);setNotice('');try{const {id}=removing;await call('documents.remove',{id});removed.current.add(id);setList(xs=>xs.filter(d=>d.id!==id));if(active===id){setInitial(undefined);select('');}setRemoving(undefined);}catch(e){setNotice(message(e));}finally{setDeleting(false);}}
 return <div className="workspace writing-workspace">
  <aside className="panel history"><div className="row spread"><strong>{noun}</strong><button className="primary" onClick={()=>beginName()}>＋ 新建</button></div><input aria-label={`搜索${noun}`} type="search" placeholder="搜索标题" maxLength={160} value={query} onChange={e=>search(e.target.value)}/><div className="history-list">{visible.length?visible.map(d=><HistoryRow key={d.id} title={d.title} updated={d.updated} active={active===d.id} open={()=>void (async()=>{await editor.current?.flush();select(d.id);})()} rename={()=>beginName(d)} remove={()=>{setNotice('');setRemoving(d);}}/>):<p className="muted">{loaded?(query?`没有匹配的${noun}`:`暂无${noun}`):'正在加载…'}</p>}</div></aside>
  {initial&&initial.id===active?<Editor ref={editor} key={initial.id} initial={initial} onSaved={updateRow}/>:<section className="panel stack writing-empty"><h2>{active||!loaded?`正在打开${noun}`:list.length?`正在打开${noun}`:'从一份新文稿开始'}</h2>{!active&&loaded&&(list.length?<p className="muted">从左侧文稿选择一份文稿继续写作。</p>:<div><button className="primary" onClick={()=>beginName()}>新建文稿</button></div>)}</section>}
  {notice&&!naming&&!renaming&&!removing&&<p role="alert">{notice}</p>}
  {(naming||renaming)&&<Modal title={renaming?`重命名${noun}`:'新建写作文稿'} close={()=>{if(!savingName){setNaming(false);setRenaming(undefined);}}}><form className="stack" onSubmit={e=>{e.preventDefault();void submitName();}}><label>{noun}名称<input data-initial-focus maxLength={160} value={name} aria-invalid={nameError||undefined} aria-describedby={nameError?'writing-name-error':undefined} onChange={e=>{setName(e.target.value);setNameError(false);}}/>{nameError&&<small id="writing-name-error" className="field-error" role="alert">请输入{noun}名称</small>}</label>{notice&&<p role="alert">{notice}</p>}<div className="row modal-actions"><button type="button" disabled={savingName} onClick={()=>{setNaming(false);setRenaming(undefined);}}>取消</button><button className="primary" disabled={savingName}>{renaming?'保存名称':`创建${noun}`}</button></div></form></Modal>}
  {removing&&<Modal title={`删除${noun}`} close={()=>{if(!deleting)setRemoving(undefined);}}><p>删除「{removing.title}」？</p>{notice&&<p role="alert">{notice}</p>}<div className="row modal-actions"><button data-initial-focus disabled={deleting} onClick={()=>setRemoving(undefined)}>取消</button><button className="danger" disabled={deleting} onClick={()=>void remove()}>确认删除</button></div></Modal>}
 </div>;
}

/** 去除持久化元数据，只保存可编辑字段。 */
function fields({title,body,idea,output,acceptedOutput,target}:Doc):Fields{return {title,body,idea,output,acceptedOutput,target};}

/** 自动保存复用修订队列；生成任务独立于编辑器生命周期，应用始终由用户确认。 */
function Editor({initial,onSaved,ref}:{initial:Doc;onSaved:(doc:Doc)=>void;ref:Ref<DocumentEditorHandle>}){
 const [doc,setDoc]=useState(initial),[topicError,setTopicError]=useState(''),[saveError,setSaveError]=useState(''),[notice,setNotice]=useState('');
 const current=useRef(initial),rev=useRef(initial.revision),queue=useRef(Promise.resolve()),edit=useRef(0),accepted=useRef<{before:Fields;after:number}|undefined>(undefined);
 const body=useRef<WritingHandle>(null),allowMock=useContext(SmokeMode),task=useWritingTask(initial.id);
 const [model,setModel]=useState(''),[selection,setSelection]=useState<WritingSelection>(),[writingTab,setWritingTab]=useState<'input'|'output'>('input');
 const [pending,setPending]=useState<WritingRequest>(),[replacement,setReplacement]=useState<'all'|'selection'>();
 const [modelReady,setModelReady]=useState(allowMock),[topicOpen,setTopicOpen]=useState(!canonicalBody(initial.body));
 const canGenerate=modelReady,output=task.output??'',hasBody=!!canonicalBody(doc.body),hasResult=!!task.open;
 /** 即时更新字段，依次保存；跳过被后续编辑完全覆盖的中间快照。 */
 function change(patch:Partial<Fields>,checkpoint=false){
  const next={...current.current,...patch};current.current=next;setDoc(next);const stamp=++edit.current;
  queue.current=queue.current.then(async()=>{if(stamp!==edit.current&&!checkpoint)return;const saved=await call('documents.save',{id:next.id,revision:rev.current,fields:fields(next),checkpoint});rev.current=saved.revision;if(stamp===edit.current){setSaveError('');onSaved(saved);}}).catch(e=>setSaveError(message(e)));
 }
 useImperativeHandle(ref,()=>({rename(title:string){change({title});},flush(){return queue.current;}}));
 /** 沿用文稿的结果字段；仅当前挂载文稿通过自己的修订队列保存结果。 */
 useEffect(()=>{if(task.output!==undefined&&task.output!==current.current.output)change({output:task.output});},[task.output]);
 /** 旧版已保存的结果仍可按需查看，默认保持正文独占。 */
 useEffect(()=>{if(initial.output&&!task.request&&!task.running)updateWritingTask(initial.id,{output:initial.output,open:false,request:{documentId:initial.id,body:initial.body,input:{operation:'初稿',source:'',idea:initial.idea,target:limitGenerationTarget(initial.target)}}});},[]);
 /** 选区变化仅更新快捷操作，不触发文稿保存。 */
 useEffect(()=>{const update=()=>setSelection(body.current?.selection());document.addEventListener('selectionchange',update);return ()=>document.removeEventListener('selectionchange',update);},[]);
 useEffect(()=>{if(task.running||task.error||task.output!==undefined)setWritingTab('output');},[task.running,task.error,task.output]);
 /** 按操作捕获正文和原选区；起稿仅发送主题，不把已有正文当作主题。 */
 function suggest(operation:SuggestionInput['operation']='初稿'){
  if(task.running||!canGenerate)return;const draft=current.current,range=operation==='润色'?selection:undefined;
  if(operation==='初稿'&&!draft.idea.trim()){setNotice('请先填写「想写什么？」');return;}
  if(operation==='初稿'&&needsWritingTopic(draft.idea)){setTopicError('再补一句你想写的主题');return;}
  setTopicError('');
  if(operation==='润色'&&!range){setNotice('请先选择需要润色的正文。');return;}
  const source=operation==='初稿'?'':range?.text??canonicalBody(draft.body);
  if(source.length>24000){setNotice('正文过长，请选择较短的一段。');return;}
  setPending({documentId:draft.id,body:draft.body,range,input:{operation,source,idea:draft.idea.trim(),target:limitGenerationTarget(draft.target),...assistantSelection(model)}});
 }
 /** 替换前核验快照；插入保留当前正文，所有应用均生成可撤销检查点。 */
 function apply(mode:'insert'|'all'|'selection',confirmed=false){
  if(!task.request||!output.trim()||task.running||isWritingClarification(output)||current.current.acceptedOutput===output)return;
  if(mode!=='insert'){const reason=writingStale(task.request,doc.id,current.current.body);if(reason){setNotice(reason);return;}if(!confirmed){setReplacement(mode);return;}}
  const before=fields(current.current);
  if(mode==='selection'&&task.request.range)body.current?.replace(task.request.range,output);
  else body.current?.apply(output,mode==='all'||!canonicalBody(current.current.body));
  change({acceptedOutput:output},true);
  accepted.current={before,after:edit.current};setTopicOpen(false);requestAnimationFrame(()=>body.current?.focus());setNotice('已写入正文，可撤销。');setWritingTab('input');updateWritingTask(doc.id,{open:false});
 }
 const undo=accepted.current?.after===edit.current&&<button onClick={()=>{setTopicOpen(!canonicalBody(accepted.current!.before.body));change(accepted.current!.before,true);accepted.current=undefined;setNotice('已撤销应用');}}>撤销采纳</button>;
 const stale=task.request?writingStale(task.request,doc.id,doc.body):'';
 const actions=<div className="row writing-apply-actions">{task.clarification||isWritingClarification(output)?null:doc.acceptedOutput===output?<button disabled>已写入</button>:task.request?.range?<button className="primary" disabled={!!stale||!!task.running||!output.trim()} onClick={()=>apply('selection')}>替换选段</button>:!hasBody?<button className="primary" disabled={!!task.running||!output.trim()} onClick={()=>apply('insert')}>写入正文</button>:<><button className="primary" disabled={!!task.running||!output.trim()} onClick={()=>apply('insert')}>插入</button><button disabled={!!stale||!!task.running||!output.trim()} onClick={()=>apply('all')}>替换全文</button></>}</div>;
 return <section className="writing-editor">
  <div className="panel writing-settings">
   <div className="writing-title"><h2 title={doc.title}>{doc.title}</h2>{saveError&&<small role="alert" title={saveError}>保存失败</small>}<div className="writing-document-actions">{hasBody&&<button disabled={!!task.running||!canGenerate} onClick={()=>suggest('改写')}>改写全文</button>}{selection&&<button disabled={!!task.running||!canGenerate} onMouseDown={e=>e.preventDefault()} onClick={()=>suggest('润色')}>润色选段</button>}</div><button className="text-link writing-topic-toggle" aria-expanded={topicOpen} onClick={()=>setTopicOpen(!topicOpen)}>{topicOpen?'收起起稿':'展开起稿'}</button></div>
   {topicOpen&&<label className="writing-topic">想写什么？<textarea aria-label="想写什么？" maxLength={8000} placeholder="写一段海边民宿的介绍，语气自然" value={doc.idea} aria-invalid={!!topicError} aria-describedby={topicError?"writing-topic-error":undefined} onChange={e=>{change({idea:e.target.value});setTopicError('');}}/>{topicError&&<small id="writing-topic-error" className="field-error" role="alert">{topicError}</small>}</label>}
   <div className="writing-generation" hidden={!topicOpen}><TargetWords value={doc.target} update={target=>change({target})} notify={setNotice}/><button className="primary" disabled={!!task.running||!canGenerate||!doc.idea.trim()} onClick={()=>suggest('初稿')}>生成初稿</button><AssistantModel compact value={model} select={setModel} onAvailability={setModelReady}/></div>

  </div>
  {hasResult&&<div className="writing-view-tabs" aria-label="编辑区域"><button aria-pressed={writingTab==='input'} onClick={()=>setWritingTab('input')}>写作</button><button aria-pressed={writingTab==='output'} onClick={()=>setWritingTab('output')}>AI 结果</button></div>}
  <div className={`document-panes writing-panes ${hasResult?'has-result':'body-only'}`} data-view={writingTab}>
   <section className="panel writing-card writing-source" aria-label="输入内容"><div className="writing-surface"><WritingPane ref={body} label="正文" text={doc.body} change={(text,checkpoint)=>change({body:text},checkpoint)} feedback={setNotice} placeholder="在这里写作或粘贴原文" count footer={undo} toolbar={!hasResult&&(task.output!==undefined||task.error||task.running)?<button className="writing-result-open" onClick={()=>{setNotice('');updateWritingTask(doc.id,{open:true});setWritingTab('output');}}>查看 AI 结果</button>:undefined}/></div></section>
   {hasResult&&<section className={`panel writing-card writing-result ${task.running||task.error?'task-pending':''}`} aria-label="AI 生成结果">{(task.running||task.error)&&<div className="writing-result-top row spread"><strong>AI 生成结果</strong><button aria-label="收起 AI 结果" onClick={()=>{updateWritingTask(doc.id,{open:false});setWritingTab('input');}}>收起</button></div>}{task.running?<p className="writing-task-status" role="status">正在生成，请稍候…正文会保留。</p>:task.error?<div className="writing-task-status stack" role="alert"><p>{task.error}</p><button disabled={!canGenerate} onClick={()=>{if(task.request)setPending({...task.request,input:{...task.request.input,...assistantSelection(model)}});}}>重试</button></div>:<div className="writing-surface"><WritingPane label="AI 生成结果" secondaryMenu toolbar={<>{actions}<button aria-label="收起 AI 结果" onClick={()=>{updateWritingTask(doc.id,{open:false});setWritingTab('input');}}>收起</button></>} text={output} change={text=>updateWritingTask(doc.id,{output:text})} feedback={setNotice} placeholder="生成结果会显示在这里" footer={stale?<small role="status">{stale}</small>:undefined}/></div>}</section>}
  </div>
  {pending&&<Modal title="确认生成" close={()=>setPending(undefined)}><p>生成{pending.input.operation==='初稿'?'初稿':pending.input.operation==='润色'?'选段润色':'全文改写'} · {pending.input.target} 字</p><p>{pending.input.model?`${pending.input.provider==='grsai'?'Grsai':'DeepSeek'} · ${pending.input.model}`:'离线 Mock'}</p><div className="row modal-actions"><button data-initial-focus onClick={()=>setPending(undefined)}>取消</button><button className="primary" disabled={!canGenerate||!!task.running} onClick={()=>{const request=pending;setPending(undefined);void generateWriting(request);}}>确认生成</button></div></Modal>}
  {replacement&&<Modal title={replacement==='selection'?'替换选段':'替换全文'} close={()=>setReplacement(undefined)}><p>{replacement==='selection'?'仅替换发起润色时选中的文字。':'将使用结果替换全文。'}应用后可撤销。</p><div className="row modal-actions"><button data-initial-focus onClick={()=>setReplacement(undefined)}>取消</button><button className="danger" onClick={()=>{const mode=replacement;setReplacement(undefined);apply(mode,true);}}>确认替换</button></div></Modal>}
  {notice&&<div className="writing-message" role="status"><span>{notice}</span><button onClick={()=>setNotice('')} aria-label="关闭提示">×</button></div>}
 </section>;
}
