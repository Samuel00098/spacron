import { Fragment, memo, useMemo } from 'react';
import { Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { parseMarkdown, type Block, type InlineNode } from './markdown';
import type { Theme } from './theme';

const MONO = Platform.OS === 'ios' ? 'Menlo' : 'monospace';
const SAFE_IMG = /^(https:\/\/|data:image\/(png|jpeg|gif|webp);base64,)/i;

function Visual({html}: {html:string}) {
  const escaped = html.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;');
  const page = `<meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; frame-src 'self' about:; base-uri 'none'; form-action 'none'"><iframe sandbox="allow-scripts" style="position:fixed;inset:0;width:100%;height:100%;border:none" srcdoc="${escaped}"></iframe>`;
  return <View style={{height:360}}><WebView originWhitelist={['*']} source={{html:page}}
    allowFileAccess={false} domStorageEnabled={false} nestedScrollEnabled
    onShouldStartLoadWithRequest={({url})=>url==='about:blank'||url==='about:srcdoc'}
    onOpenWindow={()=>{}} /></View>;
}

export const Reply = memo(function Reply({text,theme:t,visuals,localLink,heading,onImagePress}:{localLink?:(href:string)=>(()=>void)|undefined;heading?:(index:number,y:number)=>void;onImagePress?:(uri:string,alt?:string)=>void;text:string;theme:Theme;visuals?:Record<string,string>}) {
  const parts = useMemo(()=>parseMarkdown(text),[text]);
  const body = {fontSize:15.5,lineHeight:24,color:t.text};
  function inline(nodes:InlineNode[],size=15.5) {
    const isHeading = size > 16;
    return <Text selectable style={[body,{
      fontSize:size,
      lineHeight:Math.round(size * (isHeading ? 1.32 : 1.55)),
      fontWeight:isHeading?'700':'400',
      letterSpacing:size>=21?-0.45:isHeading?-0.2:0,
    }]}>
      {nodes.map((n,i)=>{
        const uri=n.image?.src;
        if(uri && SAFE_IMG.test(uri)) {
          const img = <Image accessibilityLabel={n.image?.alt} source={{uri}} resizeMode="contain" style={{width:240,height:180}}/>;
          return onImagePress
            ? <Text key={i} onPress={()=>onImagePress(uri,n.image?.alt)}>{img}</Text>
            : <Fragment key={i}>{img}</Fragment>;
        }
        const link=n.href && /^https?:\/\//i.test(n.href)?n.href:undefined;
        const open = !link && (n.href || uri) ? localLink?.((n.href || uri)!) : undefined;
        return <Text key={i} onPress={link?()=>void Linking.openURL(link).catch(()=>{}):open}
          style={{
            fontWeight:n.bold?'700':undefined,
            fontStyle:n.italic?'italic':undefined,
            textDecorationLine:n.strike?'line-through':link || open?'underline':undefined,
            fontFamily:n.code?MONO:undefined,
            fontSize:n.code?Math.max(12,size-2):undefined,
            backgroundColor:n.code?t.raised:undefined,
          }}>{n.text}</Text>;
      })}
    </Text>;
  }
  function blocks(list:Block[]) {
    return <View style={{gap:11,flexShrink:1}}>{list.map((b,i)=>{
      const headingSpacing = b.type==='heading' && i>0 ? {marginTop:b.level<=2?10:6} : undefined;
      if (heading && list===parts && b.type==='heading') {
        return <View key={i} style={headingSpacing} onLayout={e=>heading(i,e.nativeEvent.layout.y)}>{block(b)}</View>;
      }
      if (headingSpacing) {
        return <View key={i} style={headingSpacing}>{block(b)}</View>;
      }
      return <Fragment key={i}>{block(b)}</Fragment>;
    })}</View>;
  }
  function block(b:Block): React.ReactNode {
    switch(b.type) {
      case 'heading': {
        const size = Math.max(17, 25 - b.level * 2);
        return b.level === 1
          ? <View style={{paddingBottom:8,borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:t.border}}>{inline(b.inline,size)}</View>
          : inline(b.inline,size);
      }
      case 'paragraph': {
        const onlyImage = b.inline.length === 1 ? b.inline[0].image : undefined;
        if (onlyImage?.src && SAFE_IMG.test(onlyImage.src)) {
          return <Pressable accessibilityRole="button" accessibilityLabel={onlyImage.alt || 'View image'}
            disabled={!onImagePress} onPress={()=>onImagePress?.(onlyImage.src, onlyImage.alt)}
            style={({pressed})=>({alignSelf:'flex-start',borderRadius:12,overflow:'hidden',opacity:pressed?0.85:1})}>
            <Image accessibilityLabel={onlyImage.alt} source={{uri:onlyImage.src}} resizeMode="contain" style={{width:240,height:180}}/>
          </Pressable>;
        }
        const file=/^\s*::spacron-visual\{.*?file="([\w.-]+\.html)"/.exec(b.inline.map(n=>n.text).join(''))?.[1];
        if(file) return visuals?.[file]?<Visual html={visuals[file]}/>:<Text style={body}>Open {file} on desktop</Text>;
        return inline(b.inline);
      }
      case 'rule': return <View style={{height:StyleSheet.hairlineWidth,backgroundColor:t.borderStrong,marginVertical:6}}/>;
      case 'quote': return <View style={{borderLeftWidth:3,borderColor:t.borderStrong,paddingLeft:12,paddingVertical:2}}>{blocks(b.blocks)}</View>;
      case 'list': return <View style={{gap:6}}>{b.items.map((item,i)=><View key={i} style={{flexDirection:'row',gap:8}}>
        <Text style={[body,{color:t.textSecondary}]}>{item.checked!==undefined?(item.checked?'[x]':'[ ]'):b.ordered?(b.start+i)+'.':'•'}</Text>{blocks(item.blocks)}
      </View>)}</View>;
      case 'code': return <ScrollView horizontal style={{backgroundColor:t.card,borderRadius:12,borderWidth:1,borderColor:t.border}}>
        <Text selectable style={[body,{padding:14,fontFamily:MONO,fontSize:13,lineHeight:20}]}>{b.text}</Text>
      </ScrollView>;
      case 'table': return <ScrollView horizontal><View style={{borderRadius:10,borderWidth:1,borderColor:t.border,overflow:'hidden'}}>{[b.header,...b.rows].map((row,i)=>
        <View key={i} style={{flexDirection:'row',backgroundColor:i?t.card:t.raised,borderTopWidth:i?StyleSheet.hairlineWidth:0,borderTopColor:t.border}}>
          {row.map((cell,j)=><View key={j} style={{width:145,padding:9,borderLeftWidth:j?StyleSheet.hairlineWidth:0,borderLeftColor:t.border}}>{inline(cell,14)}</View>)}
        </View>)}</View></ScrollView>;
    }
  }
  return blocks(parts);
});
