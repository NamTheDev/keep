import {id,type Note} from './data';
import {now} from '../../utils/format';

export type UndoFields=Pick<Note,'archived'|'trashed'>;
export type UndoRecord={noteId:string;createdAt:string;previous:UndoFields;expected:UndoFields;workspaceId?:string;operationId?:string};
const fields=(note:Note):UndoFields=>({archived:note.archived,trashed:note.trashed});
export function stateUndo(before:Note,after:Note):UndoRecord{
  return {noteId:before.id,createdAt:before.createdAt,previous:fields(before),expected:fields(after)};
}
export function inverse(note:Note|undefined,action:UndoRecord):{ok:true;value:Note}|{ok:false;message:string}{
  if(!note)return {ok:false,message:'Note no longer exists.'};
  if(note.id!==action.noteId||note.createdAt!==action.createdAt||note.archived!==action.expected.archived||note.trashed!==action.expected.trashed)
    return {ok:false,message:'Note changed elsewhere; cannot undo.'};
  return {ok:true,value:{...note,...action.previous,updatedAt:now()}};
}
export function duplicateNote(note:Note,stamp=now()):Note{
  const copy=structuredClone(note);
  return {...copy,id:id(),createdAt:stamp,updatedAt:stamp,pinned:false,items:copy.items.map(item=>({...item,id:id()}))};
}
