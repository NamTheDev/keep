import MarkdownIt from 'markdown-it';
import {html} from './format';

// Keep Markdown local; never interpret raw HTML or load remote images.
const markdown = new MarkdownIt({html:false,breaks:true,linkify:false});
markdown.validateLink = (url:string):boolean => /^(https?:\/\/|mailto:)/i.test(url);
markdown.renderer.rules.link_open = (tokens,index,options,_env,self) => {
  const token=tokens[index];
  if(token){token.attrSet('target','_blank');token.attrSet('rel','noopener noreferrer');}
  return self.renderToken(tokens,index,options);
};
markdown.renderer.rules.image = (tokens,index) => {
  const token=tokens[index];
  return html(token?.content || 'Image');
};

export function renderMarkdown(body:string):string {
  return markdown.render(body);
}
