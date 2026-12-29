// A renamed project lists the ids and ticket keys it had (formerIds, formerKeys; docs/API.md → Renaming a project).
// Old links keep opening it: a page looks the project up by any of its ids and then corrects the address bar.
export const projectNamed=(projects,id)=>projects.find(p=>p.id===id)??projects.find(p=>p.formerIds?.includes(id));
// Every ticket prefix a text may still use, for turning ids such as APP-12 into links.
export const projectKeys=projects=>projects.flatMap(p=>[p.key,...(p.formerKeys??[])]);
// Shows the current address in place of the one that was opened, without a new history entry. A page the reader has
// left meanwhile leaves the address bar alone.
export function correctAddress(opened,current){if(opened!==current&&location.hash===opened)history.replaceState(history.state,'',current);}
