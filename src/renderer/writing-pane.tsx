import {useEffect,useImperativeHandle,useRef,useState,type ReactNode,type Ref} from 'react';
import {EditorContent,useEditor} from '@tiptap/react';
import {Markdown} from '@tiptap/markdown';
import {closeHistory} from '@tiptap/pm/history';
import StarterKit from '@tiptap/starter-kit';
import {Modal} from './modal';
import {call} from './api';

// 只允许可落回 Markdown 的排版，不加载链接、图片或任意内联样式。
const extensions=[StarterKit.configure({link:false,underline:false}),Markdown.configure({markedOptions:{breaks:true}})];

export type WritingSelection={from:number;to:number;text:string};
export type WritingHandle={selection:()=>WritingSelection|undefined;replace:(range:WritingSelection,text:string)=>void;focus:()=>void;apply:(text:string,replaceAll:boolean)=>void};

/** 写作工具的提示由样式控制延时，不依赖系统 title 的悬停速度。 */
function WritingAction({label,disabled,onClick,children}:{label:string;disabled?:boolean;onClick:()=>void;children:ReactNode}){
 return <span className="writing-action"><button type="button" aria-label={label} disabled={disabled} onClick={onClick}>{children}</button><span className="writing-tooltip" aria-hidden="true">{label}</span></span>;
}

/** 预览只切换可编辑性，不重建编辑器，也不提交文稿更新。 */
export function WritingPane({label,text,change,feedback,placeholder,count,footer,toolbar,secondaryMenu=false,ref}:{label:string;text:string;change:(text:string,checkpoint?:boolean)=>void;feedback:(notice:string)=>void;placeholder:string;count?:boolean;footer?:ReactNode;toolbar?:ReactNode;secondaryMenu?:boolean;ref?:Ref<WritingHandle>}){
 const [clearing,setClearing]=useState(false),[reading,setReading]=useState(false);
 const clearLabel=count?'清空正文':'清空结果';
 const synced=useRef(text),checkpoint=useRef(false);
 const editor=useEditor({extensions,content:text,contentType:'markdown',editable:!secondaryMenu,editorProps:{attributes:{role:'textbox','aria-label':label,'aria-multiline':'true'}},onUpdate:({editor})=>{
  const next=editor.isEmpty?'':editor.getMarkdown();synced.current=next;change(next,checkpoint.current);
 }});
 // 外部生成或采纳撤销才写回编辑器；用户输入不重置光标。
 useEffect(()=>{if(editor&&text!==synced.current){synced.current=text;editor.commands.setContent(text,{contentType:'markdown',emitUpdate:false});}},[editor,text]);
 useEffect(()=>{if(editor){editor.setEditable(!reading&&!secondaryMenu,false);editor.view.dom.setAttribute('aria-readonly',String(reading));}},[editor,reading,secondaryMenu]);
 useImperativeHandle(ref,()=>({
  /** 采纳后恢复编辑模式并将光标放到正文末尾。 */
  focus(){setReading(false);requestAnimationFrame(()=>editor?.commands.focus('end'));},
  /** 采纳通过独立原生事务插入或替换，后续键入与采纳分别撤销。 */
  apply(value,replaceAll){if(!editor)return;setReading(false);editor.setEditable(true);checkpoint.current=true;try{editor.chain().command(({tr})=>{closeHistory(tr);return true;}).insertContentAt(replaceAll?{from:0,to:editor.state.doc.content.size}:editor.state.doc.content.size,value,{contentType:'markdown'}).command(({tr})=>{closeHistory(tr);return true;}).run();editor.view.dispatch(closeHistory(editor.state.tr));}finally{checkpoint.current=false;}},
  selection(){if(!editor||editor.state.selection.empty||!editor.view.dom.contains(editor.view.dom.ownerDocument.getSelection()?.anchorNode??null))return;const {from,to}=editor.state.selection;return {from,to,text:editor.state.doc.textBetween(from,to,'\n')};},
  replace(range,value){if(!editor)return;checkpoint.current=true;try{editor.commands.insertContentAt({from:range.from,to:range.to},value,{contentType:'markdown'});}finally{checkpoint.current=false;}},
 }),[editor]);
 /** 复制整栏，写入 HTML 与不含标记的纯文本。 */
 async function copy(){if(!editor||editor.isEmpty)return;try{await call('clipboard.write',{text:editor.getText({blockSeparator:'\n'}),html:editor.getHTML()});feedback('已复制');}catch{feedback('无法复制，请尝试选中文字后手动复制。');}}
 /** 粘贴到当前光标，和键盘粘贴共用编辑器的格式解析。 */
 async function paste(){if(!editor?.isEditable)return;try{
  const {text,html}=await call('clipboard.readRich',{});if(editor.isDestroyed||!editor.isEditable)return;
  if(!text&&!html){feedback('剪贴板没有可粘贴的文字。');return;}
  if(html)editor.view.pasteHTML(html);else editor.view.pasteText(text);
  editor.commands.focus();
 }catch{feedback('无法读取剪贴板，请尝试使用系统粘贴快捷键。');}}
 /** 只清空本栏；使用编辑器事务，关闭确认框后仍可用系统撤销快捷键。 */
 function clear(){setClearing(false);if(editor&&!editor.isEmpty){editor.chain().command(({tr})=>{closeHistory(tr);return true;}).clearContent().focus().run();if(!secondaryMenu)feedback(`已清空${label}，可用撤销快捷键恢复。`);}}
 return <><div className="writing-pane-heading"><h3>{label}</h3><div className="icon-tools writing-actions">
  {!secondaryMenu&&<><WritingAction label={reading?'返回编辑':'预览排版'} onClick={()=>setReading(!reading)}>{reading?<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 5 5 5M4 20l1-5L16 4a2 2 0 0 1 3 3L8 19z"/></svg>:<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>}</WritingAction>
  <WritingAction label={`复制${label}`} disabled={!text} onClick={()=>void copy()}><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 5V4H4v12h1"/></svg></WritingAction>
  <WritingAction label={`粘贴${label}`} disabled={reading} onClick={()=>void paste()}><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="14" height="16" rx="2"/><path d="M9 5V3h6v2m-6 8h6m-6 4h6"/></svg></WritingAction>
  </>}<details className="writing-more" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))e.currentTarget.open=false;}} onKeyDown={e=>{if(e.key==='Escape'){e.currentTarget.open=false;e.currentTarget.querySelector('summary')?.focus();}}}><summary aria-label={`${label}更多操作`}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg></summary><div>{secondaryMenu&&<><button onClick={()=>void copy()} disabled={!text}>复制</button></>}<button type="button" disabled={!text||reading} onClick={e=>{const menu=e.currentTarget.closest('details');if(menu){menu.open=false;menu.querySelector('summary')?.focus();}setClearing(true);}}>{clearLabel}</button></div></details>
 {toolbar}</div></div><div className="writing-scroll"><EditorContent editor={editor} className="writing-content" data-placeholder={!text?placeholder:undefined}/></div>
 <div className="writing-footer">{count&&<small>{(editor?.getText()??'').replace(/\s/g,'').length} 字</small>}{footer}</div>
 {clearing&&<Modal title={clearLabel} close={()=>setClearing(false)}><p>清空这一栏的全部内容？其他内容不会改变。</p><div className="row modal-actions"><button data-initial-focus type="button" onClick={()=>setClearing(false)}>取消</button><button type="button" className="danger" onClick={clear}>确认清空</button></div></Modal>}
 </>;
}
