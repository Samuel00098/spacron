use proc_macro::TokenStream;
use proc_macro2::{Ident, Span, TokenStream as TokenStream2};
use quote::{format_ident, quote};
use syn::{
    parse_macro_input, FnArg, GenericArgument, ItemFn, Pat, PathArguments, ReturnType, Type,
};

/// Convert a Rust `snake_case` parameter name to Tauri-compatible `camelCase`.
/// Strips leading underscores (e.g. `_foo_bar` -> `fooBar`), matching Tauri's
/// `heck::ToLowerCamelCase` behavior for command arguments.
fn snake_to_camel(s: &str) -> String {
    let trimmed = s.trim_start_matches('_');
    let mut out = String::with_capacity(trimmed.len());
    let mut upper_next = false;
    for ch in trimmed.chars() {
        if ch == '_' {
            upper_next = true;
        } else if upper_next {
            for up in ch.to_uppercase() {
                out.push(up);
            }
            upper_next = false;
        } else {
            out.push(ch);
        }
    }
    out
}

enum ParamKind {
    State(TokenStream2),
    HostHandle,
    RpcChannel(TokenStream2),
    BinaryChannel,
    Arg {
        ty: Type,
        is_option: bool,
    },
}

fn last_segment(ty: &Type) -> Option<&syn::PathSegment> {
    if let Type::Path(tp) = ty {
        tp.path.segments.last()
    } else {
        None
    }
}

fn classify_param(ty: &Type) -> ParamKind {
    if let Some(seg) = last_segment(ty) {
        let name = seg.ident.to_string();
        if name == "State" {
            if let PathArguments::AngleBracketed(ab) = &seg.arguments {
                for arg in &ab.args {
                    if let GenericArgument::Type(inner_ty) = arg {
                        return ParamKind::State(quote! { #inner_ty });
                    }
                }
            }
        }
        if name == "HostHandle" {
            return ParamKind::HostHandle;
        }
        if name == "BinaryChannel" {
            return ParamKind::BinaryChannel;
        }
        if name == "RpcChannel" || name == "Channel" {
            if let PathArguments::AngleBracketed(ab) = &seg.arguments {
                for arg in &ab.args {
                    if let GenericArgument::Type(inner_ty) = arg {
                        return ParamKind::RpcChannel(quote! { #inner_ty });
                    }
                }
            }
        }
        if name == "Option" {
            return ParamKind::Arg {
                ty: ty.clone(),
                is_option: true,
            };
        }
    }
    ParamKind::Arg {
        ty: ty.clone(),
        is_option: false,
    }
}

fn returns_result(ret: &ReturnType) -> bool {
    let ReturnType::Type(_, ty) = ret else {
        return false;
    };
    if let Some(seg) = last_segment(ty) {
        seg.ident == "Result"
    } else {
        false
    }
}

/// Attribute macro for Spacron daemon RPC commands.
///
/// Generates a sibling `pub fn __spacron_rpc_<fn_name>` adapter that
/// unpacks camelCase (or snake_case fallback) JSON arguments, injects
/// `State<T>`, `HostHandle`, `RpcChannel<T>`, and `BinaryChannel`, runs
/// synchronous commands on `spawn_blocking`, and encodes the result into
/// `crate::rpc::RpcResult`.
#[proc_macro_attribute]
pub fn spacron_command(_attr: TokenStream, item: TokenStream) -> TokenStream {
    let func = parse_macro_input!(item as ItemFn);

    let fn_ident = &func.sig.ident;
    let wrapper_ident = format_ident!("__spacron_rpc_{}", fn_ident);
    let is_async_fn = func.sig.asyncness.is_some();
    let is_result = returns_result(&func.sig.output);

    let mut pre_extract_stmts = Vec::new();
    let mut in_body_stmts = Vec::new();
    let mut call_args = Vec::new();

    for (idx, input) in func.sig.inputs.iter().enumerate() {
        let FnArg::Typed(pat_type) = input else {
            return syn::Error::new_spanned(
                input,
                "#[spacron_command] does not support `self` parameters",
            )
            .to_compile_error()
            .into();
        };

        let raw_name = match pat_type.pat.as_ref() {
            Pat::Ident(pi) => pi.ident.to_string(),
            _ => format!("arg_{idx}"),
        };
        let local_ident = Ident::new(&format!("__arg_{idx}"), Span::call_site());
        let camel_key = snake_to_camel(&raw_name);
        let snake_key = raw_name.trim_start_matches('_').to_string();

        match classify_param(&pat_type.ty) {
            ParamKind::State(inner_ty) => {
                in_body_stmts.push(quote! {
                    let #local_ident = crate::rpc::State::new(
                        __ctx.state::<#inner_ty>()?
                    );
                });
                call_args.push(quote! { #local_ident });
            }
            ParamKind::HostHandle => {
                pre_extract_stmts.push(quote! {
                    let #local_ident = __ctx.host.clone();
                });
                call_args.push(quote! { #local_ident });
            }
            ParamKind::BinaryChannel => {
                pre_extract_stmts.push(quote! {
                    let #local_ident = __ctx.extract_binary_channel(&__args, #camel_key, #snake_key)?;
                });
                call_args.push(quote! { #local_ident });
            }
            ParamKind::RpcChannel(inner_ty) => {
                pre_extract_stmts.push(quote! {
                    let #local_ident = __ctx.extract_channel::<#inner_ty>(&__args, #camel_key, #snake_key)?;
                });
                call_args.push(quote! { #local_ident });
            }
            ParamKind::Arg { ty, is_option } => {
                if is_option {
                    pre_extract_stmts.push(quote! {
                        let #local_ident: #ty = crate::rpc::extract_optional_arg(
                            &__args, #camel_key, #snake_key
                        )?;
                    });
                } else {
                    pre_extract_stmts.push(quote! {
                        let #local_ident: #ty = crate::rpc::extract_arg(
                            &__args, #camel_key, #snake_key
                        )?;
                    });
                }
                call_args.push(quote! { #local_ident });
            }
        }
    }

    let convert_return = if is_result {
        quote! {
            match __res {
                Ok(__v) => crate::rpc::IntoRpcSuccess::into_rpc_success(__v),
                Err(__e) => Err(crate::rpc::IntoRpcError::into_rpc_error(__e)),
            }
        }
    } else {
        quote! {
            crate::rpc::IntoRpcSuccess::into_rpc_success(__res)
        }
    };

    let body = if is_async_fn {
        quote! {
            Box::pin(async move {
                #(#pre_extract_stmts)*
                #(#in_body_stmts)*
                let __res = #fn_ident(#(#call_args),*).await;
                #convert_return
            })
        }
    } else {
        quote! {
            Box::pin(async move {
                #(#pre_extract_stmts)*
                tokio::task::spawn_blocking(move || {
                    #(#in_body_stmts)*
                    let __res = #fn_ident(#(#call_args),*);
                    #convert_return
                })
                .await
                .map_err(|e| format!("Command task failed: {e}"))?
            })
        }
    };

    let expanded = quote! {
        #func

        #[doc(hidden)]
        #[allow(dead_code, unused_variables, unused_mut)]
        pub fn #wrapper_ident(
            __ctx: std::sync::Arc<crate::rpc::RpcContext>,
            __args: serde_json::Value,
        ) -> crate::rpc::RpcFuture {
            #body
        }
    };

    TokenStream::from(expanded)
}

/// Build an `RpcRegistry` from a comma-separated list of `#[spacron_command]` paths:
/// `register_commands![crate::commands::theme::theme_list, ...]`.
#[proc_macro]
pub fn register_commands(input: TokenStream) -> TokenStream {
    let paths = parse_macro_input!(
        input with syn::punctuated::Punctuated::<syn::Path, syn::Token![,]>::parse_terminated
    );
    let mut entries = Vec::with_capacity(paths.len());
    for path in paths {
        let Some(last) = path.segments.last() else {
            continue;
        };
        let cmd_name = last.ident.to_string();
        let wrapper_ident = format_ident!("__spacron_rpc_{}", last.ident);
        let mut wrapper_path = path.clone();
        if let Some(seg) = wrapper_path.segments.last_mut() {
            seg.ident = wrapper_ident;
        }
        entries.push(quote! {
            __reg.register(#cmd_name, #wrapper_path);
        });
    }
    let expanded = quote! {{
        let mut __reg = crate::rpc::registry::RpcRegistry::new();
        #(#entries)*
        __reg
    }};
    TokenStream::from(expanded)
}
