/** 首页时间精确到分钟；同一本地日显示“今天”，其余显示完整日期。 */
export function homeTime(value:string,now=new Date()){
 const date=new Date(value);
 const clock=date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
 return date.toDateString()===now.toDateString()?`今天 ${clock}`:`${date.toLocaleDateString('zh-CN')} ${clock}`;
}

/** 积分按字符串分组，保留原有小数精度，不把超大整数转换为浮点数。 */
export function groupedCredits(value:string|number){
 return String(value).replace(/^([+-]?)(\d+)(\.\d+)?$/,(_,sign:string,whole:string,fraction='')=>sign+whole.replace(/\B(?=(\d{3})+(?!\d))/g,',')+fraction);
}
