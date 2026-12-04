import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const digest=token=>createHash('sha256').update(token).digest();

export function sqliteStore(filename){
  if(filename!==':memory:')mkdirSync(dirname(filename),{recursive:true});
  const db=new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout = 3000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS bookings (
      ref TEXT PRIMARY KEY,
      owner_hash BLOB NOT NULL,
      revision TEXT NOT NULL,
      resource TEXT NOT NULL,
      starts INTEGER NOT NULL,
      ends INTEGER NOT NULL CHECK (ends > starts),
      slot TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS bookings_owner ON bookings(owner_hash,starts);
    CREATE INDEX IF NOT EXISTS bookings_overlap ON bookings(resource, starts, ends);
  `);
  const count=db.prepare('SELECT count(*) AS total FROM bookings');
  const byRef=db.prepare('SELECT ref, owner_hash, revision, slot FROM bookings WHERE ref = ?');
  const exists=db.prepare('SELECT 1 FROM bookings WHERE ref = ? AND revision = ?');
  const collision=db.prepare('SELECT 1 FROM bookings WHERE resource = ? AND starts < ? AND ends > ? AND ref != ? LIMIT 1');
  const insert=db.prepare('INSERT INTO bookings VALUES (?, ?, ?, ?, ?, ?, ?)');
  const update=db.prepare('UPDATE bookings SET revision=?, resource=?, starts=?, ends=?, slot=? WHERE ref=?');
  const remove=db.prepare('DELETE FROM bookings WHERE ref=?');
  const visible=row=>({...JSON.parse(row.slot),ref:row.ref,revision:row.revision});
  const occupied=(slot,except)=>Boolean(collision.get(slot.staffId,slot.end,slot.start,except??''));

  function write({action,slot,original,owner}){
    const current=original&&byRef.get(original.ref);
    if(action!=='book'&&(!current||current.revision!==original.revision))return {status:'stale'};
    if(action==='cancel'){
      remove.run(current.ref);
      return {status:'cancelled',booking:visible(current)};
    }
    if(occupied(slot,current?.ref))return {status:'conflict'};
    const ref=current?.ref??randomBytes(9).toString('hex');
    const revision=randomUUID();
    const payload=JSON.stringify(slot);

    if(current)update.run(revision,slot.staffId,slot.start,slot.end,payload,ref);
    else{
      insert.run(ref,digest(owner),revision,slot.staffId,slot.start,slot.end,payload);
    }
    return {status:current?'rescheduled':'booked',booking:{...slot,ref,revision}};
  }

  return {
    count:()=>count.get().total,
    isCurrent:booking=>Boolean(exists.get(booking.ref,booking.revision)),
    occupied,
    mine(owner){
      return db.prepare('SELECT ref, revision, slot FROM bookings WHERE owner_hash=? ORDER BY starts').all(digest(owner)).map(visible);
    },
    commit(proposal){
      db.exec('BEGIN IMMEDIATE');
      try{
        if(proposal.items?.length>1){
          const bookings=[];
          for(const slot of proposal.items){
            const result=write({action:'book',slot,owner:proposal.owner});
            if(result.status!=='booked'){
              db.exec('ROLLBACK');
              return {status:'conflict'};
            }
            bookings.push(result.booking);
          }
          db.exec('COMMIT');
          return {status:'booked',booking:bookings.at(-1),bookings};
        }
        const result=write(proposal);
        db.exec('COMMIT');
        return result;
      }catch(error){
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close:()=>db.close()
  };
}

// Fast isolated storage for desk tests. The same SQL and transaction rules apply.
export const memoryStore=()=>sqliteStore(':memory:');

