import {test,expect} from 'bun:test';
import {blankNote} from '../src/features/notes/data';
import {duplicateNote,inverse,stateUndo} from '../src/features/notes/actions';
import {renderMarkdown} from '../src/utils/markdown';

test('duplicate contract for text, pinned, archived and checklist notes',()=>{
  const stamp='2026-11-30T12:00:00.000Z';
  const base={...blankNote(),title:'Project X',body:'# Heading\n**Bold**',labels:['Work','Personal'],color:'#d7e8ff',reminder:'2026-12-01T09:00:00.000Z',createdAt:'2026-01-01T00:00:00.000Z',updatedAt:'2026-01-02T00:00:00.000Z'};
  const cases=[base,{...base,pinned:true},{...base,archived:true},{...base,checklist:true,items:[{id:'one',text:'Milk',checked:true},{id:'two',text:'Bread',checked:false}]}];
  for(const original of cases){
    const snapshot=structuredClone(original),copy=duplicateNote(original,stamp),another=duplicateNote(original,stamp);
    for(const key of ['title','body','color','labels','checklist','reminder','archived','trashed'] as const)expect(copy[key]).toEqual(original[key]);
    expect(renderMarkdown(copy.body)).toBe(renderMarkdown(original.body));expect(copy.pinned).toBe(false);
    expect(copy.createdAt).toBe(stamp);expect(copy.updatedAt).toBe(stamp);expect(copy.createdAt).not.toBe(original.createdAt);expect(copy.updatedAt).not.toBe(original.updatedAt);
    expect(new Set([original.id,copy.id,another.id]).size).toBe(3);
    expect(copy.items.map(({id,...item})=>item)).toEqual(original.items.map(({id,...item})=>item));
    expect(new Set([...original.items,...copy.items,...another.items].map(i=>i.id)).size).toBe(original.items.length*3);
    copy.labels.push('Independent');if(copy.items[0])copy.items[0].text='Edited copy';
    expect(original).toEqual(snapshot);
  }
});
test('local inverse preserves unrelated fields and rejects missing or replaced notes',()=>{
  const original=blankNote(),deleted={...original,trashed:true};
  const action=stateUndo(original,deleted);
  expect(inverse({...deleted,body:'new body'},action)).toMatchObject({ok:true,value:{body:'new body',trashed:false}});
  expect(inverse(undefined,action)).toMatchObject({ok:false,message:'Note no longer exists.'});
  expect(inverse({...deleted,createdAt:'different'},action)).toMatchObject({ok:false});
  expect(inverse({...deleted,trashed:false},action)).toMatchObject({ok:false});
});
