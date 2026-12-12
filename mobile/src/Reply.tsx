import { Fragment, memo, useMemo } from 'react';
import { Image, Linking, ScrollView, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { parseMarkdown, type Block, type InlineNode } from './markdown';
import type { Theme } from './theme';

function Visual({html}: {html:string}) {
  const escaped = html.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;');
  const page = `<meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; frame-src 'self' about:; base-uri 'none'; form-action 'none'"><iframe sandbox="allow-scripts" style="position:fixed;inset:0;width:100%;height:100%;border:none" srcdoc="${escaped}"></iframe>`;
  return <View style={{height:360}}><WebView originWhitelist={['*']} source={{html:page}}
    allowFileAccess={false} domStorageEnabled={false} nestedScrollEnabled
    onShouldStartLoadWithRequest={({url})=>url==='about:blank'||url==='about:srcdoc'}
    onOpenWindow={()=>{}} /></View>;
}

export const Reply = memo(function Reply({text,theme:t,visuals,localLink,heading}:{localLink?:(href:string)=>(()=>void)|undefined;heading?:(index:number,y:number)=>void;text:string;theme:Theme;visuals?:Record<string,string>}) {
  const parts = useMemo(()=>parseMarkdown(text),[text]);
  const body = {fontSize:16,lineHeight:24,color:t.text};
  function inline(nodes:InlineNode[],size=16) {
    return <Text selectable style={[body,{fontSize:size,lineHeight:size+8,fontWeight:size>16?'700':'400'}]}>
      {nodes.map((n,i)=>{
        const uri=n.image?.src;
        if(uri && /^(https:\/\/|data:image\/(png|jpeg|gif|webp);base64,)/i.test(uri))
          return <Image key={i} accessibilityLabel={n.image?.alt} source={{uri}} resizeMode="contain" style={{width:240,height:180}}/>;
        const link=n.href && /^https?:\/\//i.test(n.href)?n.href:undefined;
        const open = !link && (n.href || uri) ? localLink?.((n.href || uri)!) : undefined;
        return <Text key={i} onPress={link?()=>void Linking.openURL(link).catch(()=>{}):open}
          style={{fontWeight:n.bold?'700':undefined,fontStyle:n.italic?'italic':undefined,
            textDecorationLine:n.strike?'line-through':link || open?'underline':undefined,
            fontFamily:n.code?'monospace':undefined,backgroundColor:n.code?t.raised:undefined}}>{n.text}</Text>;
      })}
    </Text>;
  }
  function blocks(list:Block[]) {
    return <View style={{gap:10,flexShrink:1}}>{list.map((b,i)=>heading && list===parts && b.type==="heading" ? <View key={i} onLayout={e=>heading(i,e.nativeEvent.layout.y)}>{block(b)}</View> : <Fragment key={i}>{block(b)}</Fragment>)}</View>;
  }
  function block(b:Block): React.ReactNode {
    switch(b.type) {
      case 'heading': return inline(b.inline,Math.max(17,25-b.level*2));
      case 'paragraph': {
        const file=/^\s*::spacron-visual\{.*?file="([\w.-]+\.html)"/.exec(b.inline.map(n=>n.text).join(''))?.[1];
        if(file) return visuals?.[file]?<Visual html={visuals[file]}/>:<Text style={body}>Open {file} on desktop</Text>;
        return inline(b.inline);
      }
      case 'rule': return <View style={{height:1,backgroundColor:t.border}}/>;
      case 'quote': return <View style={{borderLeftWidth:3,borderColor:t.border,paddingLeft:12}}>{blocks(b.blocks)}</View>;
      case 'list': return b.items.map((item,i)=><View key={i} style={{flexDirection:'row',gap:8}}>
        <Text style={body}>{item.checked!==undefined?(item.checked?'[x]':'[ ]'):b.ordered?(b.start+i)+'.':'•'}</Text>{blocks(item.blocks)}
      </View>);
      case 'code': return <ScrollView horizontal style={{backgroundColor:t.card,borderRadius:10}}>
        <Text selectable style={[body,{padding:12,fontFamily:'monospace',fontSize:14,lineHeight:18}]}>{b.text}</Text>
      </ScrollView>;
      case 'table': return <ScrollView horizontal><View>{[b.header,...b.rows].map((row,i)=>
        <View key={i} style={{flexDirection:'row',backgroundColor:i?t.card:t.raised}}>
          {row.map((cell,j)=><View key={j} style={{width:145,padding:8,borderWidth:0.5,borderColor:t.border}}>{inline(cell)}</View>)}
        </View>)}</View></ScrollView>;
    }
  }
  return blocks(parts);
});
