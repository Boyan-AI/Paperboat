// 主进程仅向界面公开经过归类的错误。
export class AppError extends Error {
  /** 创建可安全呈现的业务错误。 */
  constructor(public code:string,message:string,public retriable=false){super(message);}
}
