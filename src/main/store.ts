import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** SQLite 仓库：实体按域隔离，保存使用版本条件，复合写入使用单个事务。 */
export async function openStore(root:string) {
  mkdirSync(root,{recursive:true,mode:0o700});
  const db=new DatabaseSync(join(root,'paperboat.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON');
  const version=Number(db.prepare('PRAGMA user_version').get()?.user_version);
  if(version>1){db.close();throw new Error('本机数据来自更新版本的纸舟');}
  if(version===0){
    if(db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) await backup(db,join(root,`pre-v1-${Date.now()}.sqlite`));
    db.exec(`BEGIN; CREATE TABLE IF NOT EXISTS records (
      namespace TEXT NOT NULL,id TEXT NOT NULL,value TEXT NOT NULL CHECK(json_valid(value)),
      revision INTEGER NOT NULL DEFAULT 1, updated TEXT NOT NULL,
      PRIMARY KEY(namespace,id));
      CREATE INDEX IF NOT EXISTS records_recent ON records(namespace, updated DESC); PRAGMA user_version=1; COMMIT;`);
  }
  const one=db.prepare('SELECT value,revision FROM records WHERE namespace=? AND id=?');
  const all=db.prepare('SELECT value,revision,updated FROM records WHERE namespace=? ORDER BY updated DESC,id');
  const insert=db.prepare('INSERT OR IGNORE INTO records(namespace,id,value,updated) VALUES (?,?,?,?)');
  const update=db.prepare('UPDATE records SET value=?,updated=?,revision=revision+1 WHERE namespace=? AND id=? AND revision=?');
  const upsert=db.prepare('INSERT INTO records(namespace,id,value,updated) VALUES (?,?,?,?) ON CONFLICT(namespace,id) DO UPDATE SET value=excluded.value, updated=excluded.updated, revision=revision+1');
  return {
    /** 读取单个实体及 SQLite 修订号。 */
    get<T>(ns:string,id:string){const row=one.get(ns,id);return row?{value:JSON.parse(String(row.value)) as T, revision:Number(row.revision)}:undefined;},
    /** 读取按最近更新排序的实体，并提供仓库实际写入时间。 */
    list<T>(ns:string){return all.all(ns).map(row=>({value:JSON.parse(String(row.value)) as T, revision:Number(row.revision),updated:String(row.updated)}));},
    /** 插入唯一实体，返回是否首次写入。 */
    insert(ns:string,id:string,value:unknown){return !!insert.run(ns,id,JSON.stringify(value),new Date().toISOString()).changes;},
    /** 仅当预期版本匹配才写入。 */
    update(ns:string,id:string,value:unknown,revision:number){return !!update.run(JSON.stringify(value),new Date().toISOString(),ns,id,revision).changes;},
    /** 保存无需乐观锁的内部实体。 */
    put(ns:string,id:string,value:unknown){upsert.run(ns,id,JSON.stringify(value),new Date().toISOString());},
    /** 原子执行同步仓库操作。 */
    tx<T>(fn:()=>T){db.exec('BEGIN IMMEDIATE');try{const value=fn();db.exec('COMMIT');return value;}catch(error){db.exec('ROLLBACK');throw error;}},
    /** 关闭数据库连接。 */
    close(){db.close();}
  };
}
export type Store=Awaited<ReturnType<typeof openStore>>;
