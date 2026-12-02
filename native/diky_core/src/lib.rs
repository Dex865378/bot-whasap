mod audio;
mod cards;
mod fuzzy;
mod imgproc;
mod media;
mod napi;
mod pdf;
mod state;
mod text;

use std::ffi::{c_void, CStr};
use std::ptr;

use napi::*;

// ============================================================================
// Generic N-API Async Work helper (executes closure on libuv worker thread)
// ============================================================================

struct BytesAsyncJob {
    work: napi_async_work,
    deferred: napi_deferred,
    task: Option<Box<dyn FnOnce() -> Option<Vec<u8>> + Send>>,
    result: Option<Vec<u8>>,
}

unsafe extern "C" fn exec_bytes_async(_env: napi_env, data: *mut c_void) {
    let job = &mut *(data as *mut BytesAsyncJob);
    if let Some(task) = job.task.take() {
        job.result = task();
    }
}

unsafe extern "C" fn complete_bytes_async(env: napi_env, status: napi_status, data: *mut c_void) {
    let job = Box::from_raw(data as *mut BytesAsyncJob);
    if status == NAPI_OK {
        let val = match &job.result {
            Some(buf) => js_buffer(env, buf),
            None => js_null(env),
        };
        (api().resolve_deferred)(env, job.deferred, val);
    } else {
        let mut err = ptr::null_mut();
        (api().create_error)(env, ptr::null_mut(), js_str(env, "async work failed"), &mut err);
        (api().reject_deferred)(env, job.deferred, err);
    }
    (api().delete_async_work)(env, job.work);
}

unsafe fn spawn_bytes_async<F>(env: napi_env, label: &str, task: F) -> napi_value
where
    F: FnOnce() -> Option<Vec<u8>> + Send + 'static,
{
    let mut deferred = ptr::null_mut();
    let mut promise = ptr::null_mut();
    if (api().create_promise)(env, &mut deferred, &mut promise) != NAPI_OK {
        return js_null(env);
    }
    let job = Box::into_raw(Box::new(BytesAsyncJob {
        work: ptr::null_mut(),
        deferred,
        task: Some(Box::new(task)),
        result: None,
    }));
    let mut work = ptr::null_mut();
    let name = js_str(env, label);
    if (api().create_async_work)(
        env,
        ptr::null_mut(),
        name,
        exec_bytes_async,
        complete_bytes_async,
        job as *mut c_void,
        &mut work,
    ) != NAPI_OK
    {
        drop(Box::from_raw(job));
        (api().resolve_deferred)(env, deferred, js_null(env));
        return promise;
    }
    (*job).work = work;
    if (api().queue_async_work)(env, work) != NAPI_OK {
        (api().delete_async_work)(env, work);
        drop(Box::from_raw(job));
        (api().resolve_deferred)(env, deferred, js_null(env));
        return promise;
    }
    promise
}

unsafe fn resolved_null_promise(env: napi_env) -> napi_value {
    let mut deferred = ptr::null_mut();
    let mut promise = ptr::null_mut();
    if (api().create_promise)(env, &mut deferred, &mut promise) != NAPI_OK {
        return js_null(env);
    }
    (api().resolve_deferred)(env, deferred, js_null(env));
    promise
}

// ============================================================================
// Media exports
// ============================================================================

unsafe extern "C" fn fn_inspeccionar_media(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<2>(env, info) else {
        return js_null(env);
    };
    if argc < 1 {
        return js_null(env);
    }
    let Some(buf) = read_buffer(env, argv[0]) else {
        return js_null(env);
    };
    let como_video = if argc >= 2 {
        read_bool(env, argv[1]).unwrap_or(false)
    } else {
        false
    };
    let m = media::inspeccionar_media(buf, como_video);
    let mut obj = ptr::null_mut();
    (api().create_object)(env, &mut obj);
    set_prop(env, obj, c"esGif", js_bool(env, m.es_gif));
    set_prop(env, obj, c"esWebp", js_bool(env, m.es_webp));
    set_prop(env, obj, c"esWebpAnimado", js_bool(env, m.es_webp_animado));
    set_prop(env, obj, c"esMp4", js_bool(env, m.es_mp4));
    set_prop(env, obj, c"esAnimado", js_bool(env, m.es_animado));
    set_prop(env, obj, c"width", js_u32(env, m.width));
    set_prop(env, obj, c"height", js_u32(env, m.height));
    set_prop(env, obj, c"ext", js_str(env, m.ext));
    obj
}

unsafe extern "C" fn fn_primer_frame_webp(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<1>(env, info) else {
        return js_null(env);
    };
    if argc < 1 {
        return js_null(env);
    }
    let Some(buf) = read_buffer(env, argv[0]) else {
        return js_null(env);
    };
    match media::primer_frame_webp(buf) {
        Some(out) => js_buffer(env, &out),
        None => js_null(env),
    }
}

unsafe extern "C" fn fn_agregar_exif_webp(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<3>(env, info) else {
        return js_null(env);
    };
    if argc < 3 {
        return js_null(env);
    }
    let Some(buf) = read_buffer(env, argv[0]) else {
        return js_null(env);
    };
    let Some(pack) = read_string(env, argv[1]) else {
        return js_null(env);
    };
    let Some(autor) = read_string(env, argv[2]) else {
        return js_null(env);
    };
    match media::agregar_exif_webp(buf, &pack, &autor) {
        Some(out) => js_buffer(env, &out),
        None => js_null(env),
    }
}

unsafe extern "C" fn fn_construir_exif(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<2>(env, info) else {
        return js_null(env);
    };
    if argc < 2 {
        return js_null(env);
    }
    let Some(pack) = read_string(env, argv[0]) else {
        return js_null(env);
    };
    let Some(autor) = read_string(env, argv[1]) else {
        return js_null(env);
    };
    let exif = media::construir_exif(&pack, &autor);
    js_buffer(env, &exif)
}

// ============================================================================
// v4.2 Image SIMD / resvg Cards / lopdf Manga PDF async exports
// ============================================================================

unsafe extern "C" fn fn_imagen_a_sticker_webp_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<4>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 4 {
        return resolved_null_promise(env);
    }
    let (Some(buf), Some(pack), Some(autor)) = (
        read_buffer(env, argv[0]),
        read_string(env, argv[2]),
        read_string(env, argv[3]),
    ) else {
        return resolved_null_promise(env);
    };
    let quality = read_f64(env, argv[1]).unwrap_or(75.0) as f32;
    let owned = buf.to_vec();
    spawn_bytes_async(env, "diky_sticker_webp", move || {
        imgproc::imagen_a_sticker_webp(&owned, quality, &pack, &autor)
    })
}

unsafe extern "C" fn fn_webp_a_png_async(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<1>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 1 {
        return resolved_null_promise(env);
    }
    let Some(buf) = read_buffer(env, argv[0]) else {
        return resolved_null_promise(env);
    };
    let owned = buf.to_vec();
    spawn_bytes_async(env, "diky_webp_to_png", move || imgproc::webp_a_png(&owned))
}

unsafe extern "C" fn fn_render_svg_a_png_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<1>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 1 {
        return resolved_null_promise(env);
    }
    let Some(svg) = read_string(env, argv[0]) else {
        return resolved_null_promise(env);
    };
    spawn_bytes_async(env, "diky_resvg_svg", move || cards::render_svg_a_png(&svg))
}

unsafe extern "C" fn fn_render_perfil_card_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<11>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 11 {
        return resolved_null_promise(env);
    }
    let nombre = read_string(env, argv[0]).unwrap_or_else(|| "Usuario".to_string());
    let rango = read_string(env, argv[1]).unwrap_or_else(|| "Estudiante".to_string());
    let nivel = read_u32(env, argv[2]).unwrap_or(1);
    let xp = read_f64(env, argv[3]).unwrap_or(0.0).max(0.0) as u64;
    let xp_max = read_f64(env, argv[4]).unwrap_or(200.0).max(1.0) as u64;
    let monedas = read_f64(env, argv[5]).unwrap_or(0.0).max(0.0) as u64;
    let clase = read_string(env, argv[6]).unwrap_or_else(|| "Novato".to_string());
    let prestigio = read_u32(env, argv[7]).unwrap_or(0);
    let win_rate = read_string(env, argv[8]).unwrap_or_else(|| "0.0".to_string());
    let mascota = read_string(env, argv[9]).unwrap_or_else(|| "Ninguna".to_string());
    let logros = read_string(env, argv[10]).unwrap_or_else(|| "Ninguno".to_string());

    spawn_bytes_async(env, "diky_perfil_card", move || {
        let data = cards::PerfilCardData {
            nombre: &nombre,
            rango: &rango,
            nivel,
            xp,
            xp_max,
            monedas,
            clase: &clase,
            prestigio,
            win_rate: &win_rate,
            mascota: &mascota,
            logros: &logros,
        };
        cards::render_perfil_card_png(&data)
    })
}

unsafe extern "C" fn fn_optimizar_webp_animado_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<4>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 1 {
        return resolved_null_promise(env);
    }
    let Some(buf) = read_buffer(env, argv[0]) else {
        return resolved_null_promise(env);
    };
    let max_bytes = if argc >= 2 {
        read_f64(env, argv[1]).unwrap_or(500_000.0).max(65_536.0) as usize
    } else {
        500_000
    };
    let pack = if argc >= 3 {
        read_string(env, argv[2]).unwrap_or_else(|| "DikyBot".to_string())
    } else {
        "DikyBot".to_string()
    };
    let autor = if argc >= 4 {
        read_string(env, argv[3]).unwrap_or_else(|| "Diky".to_string())
    } else {
        "Diky".to_string()
    };
    let owned = buf.to_vec();
    spawn_bytes_async(env, "diky_opt_webp_anim", move || {
        imgproc::optimizar_webp_animado(&owned, max_bytes, &pack, &autor)
    })
}

unsafe extern "C" fn fn_aplicar_efecto_imagen_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<7>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 2 {
        return resolved_null_promise(env);
    }
    let Some(buf) = read_buffer(env, argv[0]) else {
        return resolved_null_promise(env);
    };
    let efecto = read_string(env, argv[1]).unwrap_or_else(|| "invertir".to_string());
    let texto_arriba = if argc >= 3 { read_string(env, argv[2]).unwrap_or_default() } else { String::new() };
    let texto_abajo = if argc >= 4 { read_string(env, argv[3]).unwrap_or_default() } else { String::new() };
    let como_sticker = if argc >= 5 { read_bool(env, argv[4]).unwrap_or(false) } else { false };
    let pack = if argc >= 6 { read_string(env, argv[5]).unwrap_or_else(|| "DikyBot".to_string()) } else { "DikyBot".to_string() };
    let autor = if argc >= 7 { read_string(env, argv[6]).unwrap_or_else(|| "Diky".to_string()) } else { "Diky".to_string() };
    let owned = buf.to_vec();
    spawn_bytes_async(env, "diky_fx_image", move || {
        imgproc::aplicar_efecto_imagen(
            &owned,
            &efecto,
            &texto_arriba,
            &texto_abajo,
            como_sticker,
            &pack,
            &autor,
        )
    })
}

unsafe extern "C" fn fn_render_parque_card_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<5>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 5 {
        return resolved_null_promise(env);
    }
    let owner = read_string(env, argv[0]).unwrap_or_else(|| "Entrenador".to_string());
    let total = read_u32(env, argv[1]).unwrap_or(1);
    let page = read_u32(env, argv[2]).unwrap_or(1);
    let total_pages = read_u32(env, argv[3]).unwrap_or(1);
    let rows_tsv = read_string(env, argv[4]).unwrap_or_default();
    spawn_bytes_async(env, "diky_parque_card", move || {
        cards::render_parque_card_png(&owner, total, page, total_pages, &rows_tsv)
    })
}

unsafe extern "C" fn fn_render_mejor_card_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<3>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 3 {
        return resolved_null_promise(env);
    }
    let titulo = read_string(env, argv[0]).unwrap_or_else(|| "RANKING GLOBAL".to_string());
    let subtitulo = read_string(env, argv[1]).unwrap_or_default();
    let rows_tsv = read_string(env, argv[2]).unwrap_or_default();
    spawn_bytes_async(env, "diky_mejor_card", move || {
        cards::render_mejor_card_png(&titulo, &subtitulo, &rows_tsv)
    })
}

unsafe extern "C" fn fn_render_top_card_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<2>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 2 {
        return resolved_null_promise(env);
    }
    let tema = read_string(env, argv[0]).unwrap_or_else(|| "GENERAL".to_string());
    let rows_tsv = read_string(env, argv[1]).unwrap_or_default();
    spawn_bytes_async(env, "diky_top_card", move || {
        cards::render_top_card_png(&tema, &rows_tsv)
    })
}

unsafe extern "C" fn fn_sticker_texto_animado_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<4>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 1 {
        return resolved_null_promise(env);
    }
    let texto = read_string(env, argv[0]).unwrap_or_default();
    let estilo = if argc >= 2 { read_string(env, argv[1]).unwrap_or_else(|| "neon".to_string()) } else { "neon".to_string() };
    let pack = if argc >= 3 { read_string(env, argv[2]).unwrap_or_else(|| "DikyBot".to_string()) } else { "DikyBot".to_string() };
    let autor = if argc >= 4 { read_string(env, argv[3]).unwrap_or_else(|| "Diky".to_string()) } else { "Diky".to_string() };
    spawn_bytes_async(env, "diky_stexto_anim", move || {
        imgproc::sticker_texto_animado(&texto, &estilo, &pack, &autor)
    })
}

unsafe extern "C" fn fn_crear_collage_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<4>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 1 {
        return resolved_null_promise(env);
    }
    let Some(imgs) = read_buffer_array(env, argv[0]) else {
        return resolved_null_promise(env);
    };
    let como_sticker = if argc >= 2 { read_bool(env, argv[1]).unwrap_or(false) } else { false };
    let pack = if argc >= 3 { read_string(env, argv[2]).unwrap_or_else(|| "DikyBot".to_string()) } else { "DikyBot".to_string() };
    let autor = if argc >= 4 { read_string(env, argv[3]).unwrap_or_else(|| "Diky".to_string()) } else { "Diky".to_string() };
    spawn_bytes_async(env, "diky_collage", move || {
        imgproc::crear_collage(&imgs, como_sticker, &pack, &autor)
    })
}

unsafe extern "C" fn fn_transformar_webp_animado_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<4>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 2 {
        return resolved_null_promise(env);
    }
    let Some(buf) = read_buffer(env, argv[0]) else {
        return resolved_null_promise(env);
    };
    let modo = read_string(env, argv[1]).unwrap_or_else(|| "reversa".to_string());
    let pack = if argc >= 3 { read_string(env, argv[2]).unwrap_or_else(|| "DikyBot".to_string()) } else { "DikyBot".to_string() };
    let autor = if argc >= 4 { read_string(env, argv[3]).unwrap_or_else(|| "Diky".to_string()) } else { "Diky".to_string() };
    let owned = buf.to_vec();
    spawn_bytes_async(env, "diky_transform_webp_anim", move || {
        imgproc::transformar_webp_animado(&owned, &modo, &pack, &autor)
    })
}

unsafe extern "C" fn fn_render_wanted_card_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<3>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 3 {
        return resolved_null_promise(env);
    }
    let photo = read_buffer(env, argv[0]).map(|b| b.to_vec());
    let nombre = read_string(env, argv[1]).unwrap_or_else(|| "DESCONOCIDO".to_string());
    let bounty = read_string(env, argv[2]).unwrap_or_else(|| "10,000".to_string());
    spawn_bytes_async(env, "diky_wanted_card", move || {
        cards::render_wanted_card_png(photo.as_deref(), &nombre, &bounty)
    })
}

unsafe extern "C" fn fn_render_marco_card_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<3>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 3 {
        return resolved_null_promise(env);
    }
    let Some(buf) = read_buffer(env, argv[0]) else {
        return resolved_null_promise(env);
    };
    let estilo = read_string(env, argv[1]).unwrap_or_else(|| "neon".to_string());
    let titulo = read_string(env, argv[2]).unwrap_or_else(|| "DIKY STUDIO".to_string());
    let owned = buf.to_vec();
    spawn_bytes_async(env, "diky_marco_card", move || {
        cards::render_marco_card_png(&owned, &estilo, &titulo)
    })
}

unsafe extern "C" fn fn_render_quote_sticker_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<4>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 2 {
        return resolved_null_promise(env);
    }
    let nombre = read_string(env, argv[0]).unwrap_or_else(|| "Usuario".to_string());
    let texto = read_string(env, argv[1]).unwrap_or_default();
    let pack = if argc >= 3 { read_string(env, argv[2]).unwrap_or_else(|| "DikyBot".to_string()) } else { "DikyBot".to_string() };
    let autor = if argc >= 4 { read_string(env, argv[3]).unwrap_or_else(|| "Diky".to_string()) } else { "Diky".to_string() };
    spawn_bytes_async(env, "diky_quote_sticker", move || {
        cards::render_quote_sticker_webp(&nombre, &texto, &pack, &autor)
    })
}

unsafe extern "C" fn fn_render_ship_card_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<4>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 4 {
        return resolved_null_promise(env);
    }
    let n1 = read_string(env, argv[0]).unwrap_or_else(|| "A".to_string());
    let n2 = read_string(env, argv[1]).unwrap_or_else(|| "B".to_string());
    let pct = read_u32(env, argv[2]).unwrap_or(50);
    let verd = read_string(env, argv[3]).unwrap_or_default();
    spawn_bytes_async(env, "diky_ship_card", move || {
        cards::render_ship_card_png(&n1, &n2, pct, &verd)
    })
}

unsafe extern "C" fn fn_render_vs_card_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<7>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 7 {
        return resolved_null_promise(env);
    }
    let titulo = read_string(env, argv[0]).unwrap_or_default();
    let na = read_string(env, argv[1]).unwrap_or_default();
    let sa = read_string(env, argv[2]).unwrap_or_default();
    let nb = read_string(env, argv[3]).unwrap_or_default();
    let sb = read_string(env, argv[4]).unwrap_or_default();
    let win = read_string(env, argv[5]).unwrap_or_default();
    let det = read_string(env, argv[6]).unwrap_or_default();
    spawn_bytes_async(env, "diky_vs_card", move || {
        cards::render_vs_card_png(&titulo, &na, &sa, &nb, &sb, &win, &det)
    })
}

unsafe extern "C" fn fn_render_lista_card_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<4>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 4 {
        return resolved_null_promise(env);
    }
    let titulo = read_string(env, argv[0]).unwrap_or_default();
    let subtitulo = read_string(env, argv[1]).unwrap_or_default();
    let acento = read_string(env, argv[2]).unwrap_or_else(|| "#38bdf8".to_string());
    let rows_tsv = read_string(env, argv[3]).unwrap_or_default();
    spawn_bytes_async(env, "diky_lista_card", move || {
        cards::render_lista_card_png(&titulo, &subtitulo, &acento, &rows_tsv)
    })
}

unsafe extern "C" fn fn_render_tablero_card_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<4>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 4 {
        return resolved_null_promise(env);
    }
    let tipo = read_string(env, argv[0]).unwrap_or_default();
    let titulo = read_string(env, argv[1]).unwrap_or_default();
    let subtitulo = read_string(env, argv[2]).unwrap_or_default();
    let estado = read_string(env, argv[3]).unwrap_or_default();
    spawn_bytes_async(env, "diky_tablero_card", move || {
        cards::render_tablero_card_png(&tipo, &titulo, &subtitulo, &estado)
    })
}

unsafe extern "C" fn fn_spam_check(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<3>(env, info) else {
        return js_null(env);
    };
    if argc < 3 {
        return js_null(env);
    }
    let key = read_string(env, argv[0]).unwrap_or_default();
    let text = read_string(env, argv[1]).unwrap_or_default();
    let now = read_f64(env, argv[2]).unwrap_or(0.0).max(0.0) as u64;
    let (is_spam, similarity, count) = state::spam_check(&key, &text, now);
    let mut obj = ptr::null_mut();
    (api().create_object)(env, &mut obj);
    set_prop(env, obj, c"isSpam", js_bool(env, is_spam));
    set_prop(env, obj, c"similarity", js_u32(env, similarity));
    set_prop(env, obj, c"count", js_u32(env, count));
    obj
}

unsafe extern "C" fn fn_ensamblar_pdf_async(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<1>(env, info) else {
        return resolved_null_promise(env);
    };
    if argc < 1 {
        return resolved_null_promise(env);
    }
    let Some(pages) = read_buffer_array(env, argv[0]) else {
        return resolved_null_promise(env);
    };
    spawn_bytes_async(env, "diky_lopdf_manga", move || {
        pdf::ensamblar_pdf_mangas(&pages)
    })
}

// ============================================================================
// Audio / Protobuf exports
// ============================================================================

unsafe extern "C" fn fn_validar_ogg_opus(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<1>(env, info) else {
        return js_bool(env, false);
    };
    if argc < 1 {
        return js_bool(env, false);
    }
    let Some(buf) = read_buffer(env, argv[0]) else {
        return js_bool(env, false);
    };
    js_bool(env, audio::validar_ogg_opus(buf))
}

unsafe extern "C" fn fn_calcular_waveform_pcm(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<1>(env, info) else {
        return js_null(env);
    };
    if argc < 1 {
        return js_null(env);
    }
    let Some(buf) = read_buffer(env, argv[0]) else {
        return js_null(env);
    };
    match audio::calcular_waveform_pcm(buf) {
        Some(wf) => js_buffer(env, &wf),
        None => js_null(env),
    }
}

unsafe extern "C" fn fn_escanear_protobuf_campo(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let Some((argc, argv)) = get_args::<4>(env, info) else {
        return js_null(env);
    };
    if argc < 4 {
        return js_null(env);
    }
    let Some(buf) = read_buffer(env, argv[0]) else {
        return js_null(env);
    };
    let desde = read_u32(env, argv[1]).unwrap_or(0) as usize;
    let hasta = read_u32(env, argv[2]).unwrap_or(buf.len() as u32) as usize;
    let campo = read_u32(env, argv[3]).unwrap_or(0);
    match audio::escanear_protobuf_campo(buf, desde, hasta, campo) {
        Some((s, e)) => js_buffer(env, &buf[s..e]),
        None => js_null(env),
    }
}

// ============================================================================
// Text & Fuzzy Search exports
// ============================================================================

unsafe extern "C" fn fn_quitar_emojis(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<1>(env, info) else {
        return js_str(env, "");
    };
    if argc < 1 {
        return js_str(env, "");
    }
    let Some(s) = read_string(env, argv[0]) else {
        return js_str(env, "");
    };
    let res = text::quitar_emojis(&s);
    js_str(env, &res)
}

unsafe extern "C" fn fn_normalizar_comando(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<1>(env, info) else {
        return js_str(env, "");
    };
    if argc < 1 {
        return js_str(env, "");
    }
    let Some(s) = read_string(env, argv[0]) else {
        return js_str(env, "");
    };
    let res = text::normalizar_comando(&s);
    js_str(env, &res)
}

unsafe extern "C" fn fn_sanitizar_texto(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<5>(env, info) else {
        return js_str(env, "");
    };
    if argc < 1 {
        return js_str(env, "");
    }
    let Some(s) = read_string(env, argv[0]) else {
        return js_str(env, "");
    };
    let remove_html = if argc >= 2 { read_bool(env, argv[1]).unwrap_or(true) } else { true };
    let trim = if argc >= 3 { read_bool(env, argv[2]).unwrap_or(true) } else { true };
    let max_len = if argc >= 4 { read_u32(env, argv[3]).unwrap_or(1000) as usize } else { 1000 };
    let allow_newlines = if argc >= 5 { read_bool(env, argv[4]).unwrap_or(false) } else { false };
    let res = text::sanitizar_texto(&s, remove_html, trim, max_len, allow_newlines);
    js_str(env, &res)
}

unsafe fn hits_to_js_array(env: napi_env, hits: &[(usize, u32)]) -> napi_value {
    let mut arr = ptr::null_mut();
    (api().create_array_with_length)(env, hits.len(), &mut arr);
    for (i, (idx, score)) in hits.iter().enumerate() {
        let mut item = ptr::null_mut();
        (api().create_object)(env, &mut item);
        set_prop(env, item, c"index", js_u32(env, *idx as u32));
        set_prop(env, item, c"score", js_u32(env, *score));
        (api().set_element)(env, arr, i as u32, item);
    }
    arr
}

unsafe extern "C" fn fn_buscar_fuzzy(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<3>(env, info) else {
        return hits_to_js_array(env, &[]);
    };
    if argc < 2 {
        return hits_to_js_array(env, &[]);
    }
    let (Some(query), Some(cands)) = (read_string(env, argv[0]), read_string_array(env, argv[1]))
    else {
        return hits_to_js_array(env, &[]);
    };
    let max_results = if argc >= 3 {
        read_u32(env, argv[2]).unwrap_or(10) as usize
    } else {
        10
    };
    let hits = fuzzy::buscar_fuzzy(&query, &cands, max_results);
    hits_to_js_array(env, &hits)
}

unsafe extern "C" fn fn_fuzzy_index_create(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<1>(env, info) else {
        return js_u32(env, 0);
    };
    if argc < 1 {
        return js_u32(env, 0);
    }
    let Some(cands) = read_string_array(env, argv[0]) else {
        return js_u32(env, 0);
    };
    js_u32(env, fuzzy::fuzzy_index_create(&cands))
}

unsafe extern "C" fn fn_fuzzy_index_query(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<3>(env, info) else {
        return hits_to_js_array(env, &[]);
    };
    if argc < 2 {
        return hits_to_js_array(env, &[]);
    }
    let id = read_u32(env, argv[0]).unwrap_or(0);
    let Some(query) = read_string(env, argv[1]) else {
        return hits_to_js_array(env, &[]);
    };
    let max_results = if argc >= 3 {
        read_u32(env, argv[2]).unwrap_or(10) as usize
    } else {
        10
    };
    let hits = fuzzy::fuzzy_index_query(id, &query, max_results);
    hits_to_js_array(env, &hits)
}

// ============================================================================
// State exports: RateLimiter, AntiBanRing, StickerCacheStore, LatencyTracker
// ============================================================================

unsafe extern "C" fn fn_rl_create(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<2>(env, info) else {
        return js_u32(env, 0);
    };
    let max_entries = if argc >= 1 { read_u32(env, argv[0]).unwrap_or(10000) as usize } else { 10000 };
    let ttl_ms = if argc >= 2 { read_f64(env, argv[1]).unwrap_or(120000.0) as u64 } else { 120000 };
    js_u32(env, state::rl_create(max_entries, ttl_ms))
}

unsafe extern "C" fn fn_rl_check(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<5>(env, info) else {
        return js_null(env);
    };
    if argc < 5 {
        return js_null(env);
    }
    let id = read_u32(env, argv[0]).unwrap_or(0);
    let key = read_string(env, argv[1]).unwrap_or_default();
    let max_req = read_u32(env, argv[2]).unwrap_or(1);
    let window_ms = read_f64(env, argv[3]).unwrap_or(60000.0) as u64;
    let now = read_f64(env, argv[4]).unwrap_or(0.0) as u64;

    let (allowed, remaining, reset_time, retry_after) = state::rl_check(id, &key, max_req, window_ms, now);
    let mut obj = ptr::null_mut();
    (api().create_object)(env, &mut obj);
    set_prop(env, obj, c"allowed", js_bool(env, allowed));
    set_prop(env, obj, c"remaining", js_u32(env, remaining));
    set_prop(env, obj, c"resetTime", js_f64(env, reset_time as f64));
    if !allowed {
        set_prop(env, obj, c"retryAfter", js_u32(env, retry_after));
    }
    obj
}

unsafe extern "C" fn fn_rl_increment(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<4>(env, info) else {
        return js_undefined(env);
    };
    if argc < 4 {
        return js_undefined(env);
    }
    let id = read_u32(env, argv[0]).unwrap_or(0);
    let key = read_string(env, argv[1]).unwrap_or_default();
    let window_ms = read_f64(env, argv[2]).unwrap_or(60000.0) as u64;
    let now = read_f64(env, argv[3]).unwrap_or(0.0) as u64;
    state::rl_increment(id, &key, window_ms, now);
    js_undefined(env)
}

unsafe extern "C" fn fn_rl_status(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<5>(env, info) else {
        return js_null(env);
    };
    if argc < 5 {
        return js_null(env);
    }
    let id = read_u32(env, argv[0]).unwrap_or(0);
    let key = read_string(env, argv[1]).unwrap_or_default();
    let max_req = read_u32(env, argv[2]).unwrap_or(1);
    let window_ms = read_f64(env, argv[3]).unwrap_or(60000.0) as u64;
    let now = read_f64(env, argv[4]).unwrap_or(0.0) as u64;
    let (limit, remaining, used, reset_time) = state::rl_status(id, &key, max_req, window_ms, now);
    let mut obj = ptr::null_mut();
    (api().create_object)(env, &mut obj);
    set_prop(env, obj, c"limit", js_u32(env, limit));
    set_prop(env, obj, c"remaining", js_u32(env, remaining));
    set_prop(env, obj, c"used", js_u32(env, used));
    set_prop(env, obj, c"resetTime", js_f64(env, reset_time as f64));
    obj
}

unsafe extern "C" fn fn_rl_size(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<1>(env, info) else {
        return js_u32(env, 0);
    };
    let id = if argc >= 1 { read_u32(env, argv[0]).unwrap_or(0) } else { 0 };
    js_u32(env, state::rl_size(id) as u32)
}

unsafe extern "C" fn fn_ab_create(env: napi_env, _info: napi_callback_info) -> napi_value {
    js_u32(env, state::ab_create())
}

unsafe extern "C" fn fn_ab_record(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<2>(env, info) else {
        return js_undefined(env);
    };
    if argc >= 2 {
        let id = read_u32(env, argv[0]).unwrap_or(0);
        let now = read_f64(env, argv[1]).unwrap_or(0.0) as u64;
        state::ab_record(id, now);
    }
    js_undefined(env)
}

unsafe extern "C" fn fn_ab_counts(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<3>(env, info) else {
        return js_null(env);
    };
    if argc < 3 {
        return js_null(env);
    }
    let id = read_u32(env, argv[0]).unwrap_or(0);
    let now = read_f64(env, argv[1]).unwrap_or(0.0) as u64;
    let max_min = read_u32(env, argv[2]).unwrap_or(24) as usize;
    let (en_min, en_hora, oldest_min, oldest_hora) = state::ab_counts(id, now, max_min);
    let mut obj = ptr::null_mut();
    (api().create_object)(env, &mut obj);
    set_prop(env, obj, c"enMin", js_u32(env, en_min as u32));
    set_prop(env, obj, c"enHora", js_u32(env, en_hora as u32));
    set_prop(env, obj, c"oldestMin", js_f64(env, oldest_min as f64));
    set_prop(env, obj, c"oldestHora", js_f64(env, oldest_hora as f64));
    obj
}

unsafe extern "C" fn fn_ab_suppress(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<3>(env, info) else {
        return js_undefined(env);
    };
    if argc >= 3 {
        let id = read_u32(env, argv[0]).unwrap_or(0);
        let gid = read_string(env, argv[1]).unwrap_or_default();
        let until = read_f64(env, argv[2]).unwrap_or(0.0) as u64;
        state::ab_suppress(id, &gid, until);
    }
    js_undefined(env)
}

unsafe extern "C" fn fn_ab_is_suppressed(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<3>(env, info) else {
        return js_bool(env, false);
    };
    if argc < 3 {
        return js_bool(env, false);
    }
    let id = read_u32(env, argv[0]).unwrap_or(0);
    let gid = read_string(env, argv[1]).unwrap_or_default();
    let now = read_f64(env, argv[2]).unwrap_or(0.0) as u64;
    js_bool(env, state::ab_is_suppressed(id, &gid, now))
}

unsafe extern "C" fn fn_sc_get(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<2>(env, info) else {
        return js_null(env);
    };
    if argc < 2 {
        return js_null(env);
    }
    let Some(key) = read_string(env, argv[0]) else {
        return js_null(env);
    };
    let now = read_f64(env, argv[1]).unwrap_or(0.0) as u64;
    match state::sc_get(&key, now) {
        Some(json) => js_str(env, &json),
        None => js_null(env),
    }
}

unsafe extern "C" fn fn_sc_set(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<4>(env, info) else {
        return js_undefined(env);
    };
    if argc >= 3 {
        if let (Some(key), Some(json)) = (read_string(env, argv[0]), read_string(env, argv[1])) {
            let now = read_f64(env, argv[2]).unwrap_or(0.0) as u64;
            let max_entries = if argc >= 4 { read_u32(env, argv[3]).unwrap_or(500) as usize } else { 500 };
            state::sc_set(&key, json, now, max_entries);
        }
    }
    js_undefined(env)
}

unsafe extern "C" fn fn_sc_delete(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<1>(env, info) else {
        return js_bool(env, false);
    };
    if argc < 1 {
        return js_bool(env, false);
    }
    let Some(key) = read_string(env, argv[0]) else {
        return js_bool(env, false);
    };
    js_bool(env, state::sc_delete(&key))
}

unsafe extern "C" fn fn_sc_clear(env: napi_env, _info: napi_callback_info) -> napi_value {
    state::sc_clear();
    js_undefined(env)
}

unsafe extern "C" fn fn_sc_stats(env: napi_env, _info: napi_callback_info) -> napi_value {
    let (ram, max_ram, bytes) = state::sc_stats();
    let mut obj = ptr::null_mut();
    (api().create_object)(env, &mut obj);
    set_prop(env, obj, c"ram", js_u32(env, ram as u32));
    set_prop(env, obj, c"maxRam", js_u32(env, max_ram as u32));
    set_prop(env, obj, c"bytes", js_u32(env, bytes as u32));
    obj
}

unsafe extern "C" fn fn_sc_url_vigente(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<2>(env, info) else {
        return js_bool(env, true);
    };
    if argc < 2 {
        return js_bool(env, true);
    }
    let url = read_string(env, argv[0]).unwrap_or_default();
    let now_ms = read_f64(env, argv[1]).unwrap_or(0.0) as u64;
    js_bool(env, state::sc_url_vigente(&url, now_ms))
}

unsafe extern "C" fn fn_lat_record(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some((argc, argv)) = get_args::<2>(env, info) else {
        return js_undefined(env);
    };
    if argc >= 2 {
        let cmd = read_string(env, argv[0]).unwrap_or_default();
        let ms = read_f64(env, argv[1]).unwrap_or(0.0).max(0.0) as u64;
        state::lat_record(&cmd, ms);
    }
    js_undefined(env)
}

unsafe extern "C" fn fn_lat_summary(env: napi_env, _info: napi_callback_info) -> napi_value {
    let Some((n, p50, p95, max, top)) = state::lat_summary() else {
        return js_null(env);
    };
    let mut obj = ptr::null_mut();
    (api().create_object)(env, &mut obj);
    set_prop(env, obj, c"muestras", js_u32(env, n as u32));
    set_prop(env, obj, c"p50", js_f64(env, p50 as f64));
    set_prop(env, obj, c"p95", js_f64(env, p95 as f64));
    set_prop(env, obj, c"max", js_f64(env, max as f64));

    let mut arr = ptr::null_mut();
    (api().create_array_with_length)(env, top.len(), &mut arr);
    for (i, (cmd, cnt, avg)) in top.iter().enumerate() {
        let mut item = ptr::null_mut();
        (api().create_object)(env, &mut item);
        set_prop(env, item, c"comando", js_str(env, cmd));
        set_prop(env, item, c"n", js_u32(env, *cnt));
        set_prop(env, item, c"promedioMs", js_f64(env, *avg as f64));
        (api().set_element)(env, arr, i as u32, item);
    }
    set_prop(env, obj, c"masLentos", arr);
    obj
}

// ============================================================================
// Module registration (N-API v8)
// ============================================================================

#[no_mangle]
pub unsafe extern "C" fn node_api_module_get_api_version_v1() -> i32 {
    8
}

#[no_mangle]
pub unsafe extern "C" fn napi_register_module_v1(
    env: napi_env,
    exports: napi_value,
) -> napi_value {
    let fns: &[(&CStr, napi_callback)] = &[
        (c"inspeccionarMedia", fn_inspeccionar_media),
        (c"primerFrameWebp", fn_primer_frame_webp),
        (c"agregarExifWebp", fn_agregar_exif_webp),
        (c"construirExif", fn_construir_exif),
        (c"imagenAStickerWebpAsync", fn_imagen_a_sticker_webp_async),
        (c"optimizarWebpAnimadoAsync", fn_optimizar_webp_animado_async),
        (c"aplicarEfectoImagenAsync", fn_aplicar_efecto_imagen_async),
        (c"stickerTextoAnimadoAsync", fn_sticker_texto_animado_async),
        (c"crearCollageAsync", fn_crear_collage_async),
        (c"transformarWebpAnimadoAsync", fn_transformar_webp_animado_async),
        (c"webpAPngAsync", fn_webp_a_png_async),
        (c"renderSvgAPngAsync", fn_render_svg_a_png_async),
        (c"renderPerfilCardAsync", fn_render_perfil_card_async),
        (c"renderParqueCardAsync", fn_render_parque_card_async),
        (c"renderMejorCardAsync", fn_render_mejor_card_async),
        (c"renderTopCardAsync", fn_render_top_card_async),
        (c"renderWantedCardAsync", fn_render_wanted_card_async),
        (c"renderMarcoCardAsync", fn_render_marco_card_async),
        (c"renderQuoteStickerAsync", fn_render_quote_sticker_async),
        (c"renderShipCardAsync", fn_render_ship_card_async),
        (c"renderVsCardAsync", fn_render_vs_card_async),
        (c"renderListaCardAsync", fn_render_lista_card_async),
        (c"renderTableroCardAsync", fn_render_tablero_card_async),
        (c"spamCheck", fn_spam_check),
        (c"ensamblarPdfAsync", fn_ensamblar_pdf_async),
        (c"validarOggOpus", fn_validar_ogg_opus),
        (c"calcularWaveformPcm", fn_calcular_waveform_pcm),
        (c"escanearProtobufCampo", fn_escanear_protobuf_campo),
        (c"quitarEmojis", fn_quitar_emojis),
        (c"normalizarComando", fn_normalizar_comando),
        (c"sanitizarTexto", fn_sanitizar_texto),
        (c"buscarFuzzy", fn_buscar_fuzzy),
        (c"fuzzyIndexCreate", fn_fuzzy_index_create),
        (c"fuzzyIndexQuery", fn_fuzzy_index_query),
        (c"rlCreate", fn_rl_create),
        (c"rlCheck", fn_rl_check),
        (c"rlIncrement", fn_rl_increment),
        (c"rlStatus", fn_rl_status),
        (c"rlSize", fn_rl_size),
        (c"abCreate", fn_ab_create),
        (c"abRecord", fn_ab_record),
        (c"abCounts", fn_ab_counts),
        (c"abSuppress", fn_ab_suppress),
        (c"abIsSuppressed", fn_ab_is_suppressed),
        (c"scGet", fn_sc_get),
        (c"scSet", fn_sc_set),
        (c"scDelete", fn_sc_delete),
        (c"scClear", fn_sc_clear),
        (c"scStats", fn_sc_stats),
        (c"scUrlVigente", fn_sc_url_vigente),
        (c"latRecord", fn_lat_record),
        (c"latSummary", fn_lat_summary),
    ];
    for &(name, cb) in fns {
        export_fn(env, exports, name, cb);
    }
    set_prop(env, exports, c"engineVersion", js_str(env, "diky_core-4.4.0-rust"));
    exports
}

// ============================================================================
// Unit tests (cargo test --offline)
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn make_sample_png(w: u32, h: u32) -> Vec<u8> {
        let img = image::RgbaImage::from_fn(w, h, |x, y| {
            image::Rgba([(x % 255) as u8, (y % 255) as u8, 128, 255])
        });
        let mut cur = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut cur, image::ImageFormat::Png)
            .unwrap();
        cur.into_inner()
    }

    #[test]
    fn test_media_signatures_and_exif() {
        let mut vp8l = Vec::new();
        vp8l.extend_from_slice(b"RIFF");
        vp8l.extend_from_slice(&20u32.to_le_bytes());
        vp8l.extend_from_slice(b"WEBP");
        vp8l.extend_from_slice(b"VP8L");
        vp8l.extend_from_slice(&8u32.to_le_bytes());
        vp8l.push(0x2f);
        let packed: u32 = 9 | (9 << 14);
        vp8l.extend_from_slice(&packed.to_le_bytes());
        vp8l.extend_from_slice(&[0u8; 3]);

        let info = media::inspeccionar_media(&vp8l, false);
        assert!(info.es_webp);
        assert!(!info.es_animado);
        assert_eq!((info.width, info.height), (10, 10));

        let with_exif = media::agregar_exif_webp(&vp8l, "pack", "autor").unwrap();
        assert_eq!(&with_exif[0..4], b"RIFF");
        assert_eq!(&with_exif[8..12], b"WEBP");
        assert_eq!(&with_exif[12..16], b"VP8X");
        assert!(with_exif.windows(4).any(|w| w == b"EXIF"));
        assert!(with_exif.windows(8).any(|w| w == b"diky-bot"));
    }

    #[test]
    fn test_imgproc_simd_sticker_and_webp_to_png() {
        let png = make_sample_png(640, 320);
        let sticker = imgproc::imagen_a_sticker_webp(&png, 75.0, "p", "a").unwrap();
        assert_eq!(&sticker[0..4], b"RIFF");
        assert_eq!(&sticker[8..12], b"WEBP");
        assert!(sticker.windows(4).any(|w| w == b"EXIF"));
        assert_eq!(media::dimensiones_webp(&sticker), (512, 512));

        let back_png = imgproc::webp_a_png(&sticker).unwrap();
        assert_eq!(&back_png[0..8], b"\x89PNG\r\n\x1a\n");
    }

    #[test]
    fn test_resvg_perfil_card_and_lopdf() {
        let card = cards::render_perfil_card_png(&cards::PerfilCardData {
            nombre: "Dex & <Test>",
            rango: "Kage",
            nivel: 220,
            xp: 1500,
            xp_max: 44000,
            monedas: 99999,
            clase: "Hacker",
            prestigio: 2,
            win_rate: "78.5",
            mascota: "Dragon",
            logros: "Millonario | Leyenda",
        })
        .unwrap();
        assert_eq!(&card[0..8], b"\x89PNG\r\n\x1a\n");
        assert!(card.len() > 2000);

        let p1 = make_sample_png(300, 400);
        let p2 = make_sample_png(300, 450);
        let pdf_bytes = pdf::ensamblar_pdf_mangas(&[p1, p2]).unwrap();
        assert!(pdf_bytes.starts_with(b"%PDF-"));
    }

    #[test]
    fn test_ogg_opus_and_waveform() {
        let mut ogg = Vec::new();
        for page in 0..3u8 {
            ogg.extend_from_slice(b"OggS");
            ogg.extend_from_slice(&[0u8; 22]);
            ogg.push(1);
            let body: &[u8] = if page == 0 {
                b"OpusHead12345678901234567890"
            } else {
                b"1234567890123456789012345678901234567890"
            };
            ogg.push(body.len() as u8);
            ogg.extend_from_slice(body);
        }
        assert!(audio::validar_ogg_opus(&ogg));
        assert!(!audio::validar_ogg_opus(b"OggSshort"));

        let mut pcm = vec![0u8; 640];
        for i in (0..640).step_by(2) {
            let v = ((i as i16) * 20).to_le_bytes();
            pcm[i] = v[0];
            pcm[i + 1] = v[1];
        }
        let wf = audio::calcular_waveform_pcm(&pcm).unwrap();
        assert_eq!(wf.len(), 64);
        assert_eq!(wf[63], 100);
        assert!(audio::calcular_waveform_pcm(&[0u8; 100]).is_none());
    }

    #[test]
    fn test_protobuf_scan() {
        let msg = [0x08, 0x01, 0xD2, 0x01, 0x04, b'a', b'b', b'c', b'd'];
        let (s, e) = audio::escanear_protobuf_campo(&msg, 0, msg.len(), 26).unwrap();
        assert_eq!(&msg[s..e], b"abcd");
        assert!(audio::escanear_protobuf_campo(&msg, 0, msg.len(), 99).is_none());
    }

    #[test]
    fn test_text_cleaning_and_command_norm() {
        assert_eq!(text::quitar_emojis("Hola 😀 mundo ✅🎉"), "Hola mundo");
        assert_eq!(text::quitar_emojis("Bandera 🇦🇷 lista"), "Bandera lista");
        assert_eq!(text::quitar_emojis("Tecla 1️⃣ y #️⃣"), "Tecla y");
        assert_eq!(text::quitar_emojis("✨ ─── MENU ─── ✨"), "MENU");
        assert_eq!(text::quitar_emojis("Hola (╯°□°）╯︵ ┻━┻"), "Hola");
        assert_eq!(text::quitar_emojis("¯\\_(ツ)_/¯ Listo"), "Listo");
        assert_eq!(text::normalizar_comando("  !Menú, "), "!menu");
    }

    #[test]
    fn test_state_stores() {
        let rl = state::rl_create(100, 60000);
        let r1 = state::rl_check(rl, "u1", 2, 10000, 1000);
        assert!(r1.0);
        assert_eq!(r1.1, 1);
        let r2 = state::rl_check(rl, "u1", 2, 10000, 2000);
        assert!(r2.0);
        let r3 = state::rl_check(rl, "u1", 2, 10000, 3000);
        assert!(!r3.0);

        let ab = state::ab_create();
        state::ab_record(ab, 1000);
        state::ab_record(ab, 2000);
        assert_eq!(state::ab_counts(ab, 3000, 24).0, 2);

        state::sc_clear();
        state::sc_set("k1", "{\"a\":1}".to_string(), 100, 5);
        assert_eq!(state::sc_get("k1", 200).as_deref(), Some("{\"a\":1}"));
        assert!(state::sc_url_vigente("https://mmg.whatsapp.net/x?oe=ffffffff", 1000));
        assert!(!state::sc_url_vigente("https://mmg.whatsapp.net/x?oe=1", 100000));
    }

    #[test]
    fn test_fuzzy_nucleo_and_cached_index() {
        let cands = vec![
            "One Piece".to_string(),
            "Naruto Shippuden".to_string(),
            "Berserk".to_string(),
            "Jujutsu Kaisen".to_string(),
        ];
        // Typo
        let h1 = fuzzy::buscar_fuzzy("narutoo", &cands, 3);
        assert_eq!(h1[0].0, 1);
        // Subsequence via nucleo-matcher
        let h_sub = fuzzy::buscar_fuzzy("nrt sh", &cands, 3);
        assert_eq!(h_sub[0].0, 1);

        let idx_id = fuzzy::fuzzy_index_create(&cands);
        assert!(idx_id > 0);
        let hi = fuzzy::fuzzy_index_query(idx_id, "bersrk", 3);
        assert_eq!(hi[0].0, 2);
    }

    #[test]
    fn test_v43_rare_names_cards_effects_and_anim_webp() {
        // Nombres raros unicode -> ASCII limpio sin cuadritos
        assert_eq!(cards::normalizar_texto_card("𝕯𝖊𝖝 🔥", 24, "U"), "Dex");
        assert_eq!(cards::normalizar_texto_card("ᴅᴇx ⚡ 𝟏𝟐𝟑", 24, "U"), "DEx 123");
        assert_eq!(cards::normalizar_texto_card("山田太郎", 24, "U"), "山田太郎");

        let p_card = cards::render_parque_card_png(
            "𝕯𝖊𝖝 🔥",
            3,
            1,
            1,
            "T-Rex\t2\t1\t1\t95\t40\t101\tdinosaurio\nFénix\t0\t2\t0\t75\t10\t100\tave\nDragon Oscuro\t1\t1\t0\t30\t80\t123\tdragon",
        )
        .unwrap();
        assert_eq!(&p_card[0..8], b"\x89PNG\r\n\x1a\n");

        let m_card = cards::render_mejor_card_png(
            "LEADERBOARD GLOBAL",
            "Top Nivel",
            "𝕯𝖊𝖝\t520\tDeidad\nLuna\t310\tSannin\nKai\t210\tKage\nAna\t90\tChunin",
        )
        .unwrap();
        assert_eq!(&m_card[0..8], b"\x89PNG\r\n\x1a\n");

        let t_card = cards::render_top_card_png("MAS PROS", "1\t𝕯𝖊𝖝\n2\tLuna\n3\tKai\n4\tAna\n5\tLeo").unwrap();
        assert_eq!(&t_card[0..8], b"\x89PNG\r\n\x1a\n");

        // Efectos estáticos + sticker
        let png = make_sample_png(240, 240);
        for eff in ["invertir", "gris", "sepia", "pixel", "blur", "espejo", "rotar", "deepfry", "circulo"] {
            let fx_png = imgproc::aplicar_efecto_imagen(&png, eff, "", "", false, "p", "a").unwrap();
            assert_eq!(&fx_png[0..8], b"\x89PNG\r\n\x1a\n");
        }
        let fx_meme = imgproc::aplicar_efecto_imagen(&png, "meme", "𝕳𝖔𝖑𝖆", "MUNDO", true, "p", "a").unwrap();
        assert_eq!(&fx_meme[0..4], b"RIFF");
        assert!(fx_meme.windows(4).any(|w| w == b"EXIF"));

        // Animado WebP: construir 4 frames, comprimir y aplicar efecto animado
        let mut cfg = webp::WebPConfig::new().unwrap();
        cfg.lossless = 0;
        cfg.quality = 90.0;
        let mut anim = webp::AnimEncoder::new(128, 128, &cfg);
        let f1 = vec![255u8; 128 * 128 * 4];
        let mut f2 = vec![40u8; 128 * 128 * 4];
        for px in f2.chunks_exact_mut(4) {
            px[0] = 220;
            px[3] = 255;
        }
        anim.add_frame(webp::AnimFrame::from_rgba(&f1, 128, 128, 0));
        anim.add_frame(webp::AnimFrame::from_rgba(&f2, 128, 128, 60));
        anim.add_frame(webp::AnimFrame::from_rgba(&f1, 128, 128, 120));
        let webp_anim = anim.encode();

        let opt = imgproc::optimizar_webp_animado(&webp_anim, 64 * 1024, "pack", "autor").unwrap();
        assert_eq!(&opt[0..4], b"RIFF");
        assert!(opt.windows(4).any(|w| w == b"ANIM"));
        assert!(opt.windows(4).any(|w| w == b"EXIF"));

        let anim_fx = imgproc::aplicar_efecto_imagen(&webp_anim, "invertir", "", "", true, "pack", "autor").unwrap();
        assert_eq!(&anim_fx[0..4], b"RIFF");
        assert!(anim_fx.windows(4).any(|w| w == b"ANIM"));
        assert!(anim_fx.windows(4).any(|w| w == b"EXIF"));
    }

    #[test]
    fn test_v44_features_and_smart_spam() {
        let png = make_sample_png(220, 220);

        let st = imgproc::sticker_texto_animado("Hola Diky!", "neon", "p", "a").unwrap();
        assert_eq!(&st[0..4], b"RIFF");
        assert!(st.windows(4).any(|w| w == b"ANIM"));
        assert!(st.windows(4).any(|w| w == b"EXIF"));

        let col = imgproc::crear_collage(&[png.clone(), png.clone(), png.clone()], false, "p", "a").unwrap();
        assert_eq!(&col[0..8], b"\x89PNG\r\n\x1a\n");

        let rev = imgproc::transformar_webp_animado(&st, "reversa", "p", "a").unwrap();
        assert!(rev.windows(4).any(|w| w == b"ANIM"));
        let fast = imgproc::transformar_webp_animado(&st, "rapido", "p", "a").unwrap();
        assert!(fast.windows(4).any(|w| w == b"ANIM"));

        let wanted = cards::render_wanted_card_png(Some(&png), "𝕯𝖊𝖝 🔥", "250,000").unwrap();
        assert_eq!(&wanted[0..8], b"\x89PNG\r\n\x1a\n");
        let marco = cards::render_marco_card_png(&png, "polaroid", "Diky Studio").unwrap();
        assert_eq!(&marco[0..8], b"\x89PNG\r\n\x1a\n");
        let quote = cards::render_quote_sticker_webp("𝕯𝖊𝖝", "Mensaje de prueba largo para quote", "p", "a").unwrap();
        assert_eq!(&quote[0..4], b"RIFF");
        let ship = cards::render_ship_card_png("Ana", "Luis", 88, "Pareja perfecta").unwrap();
        assert_eq!(&ship[0..8], b"\x89PNG\r\n\x1a\n");
        let vs = cards::render_vs_card_png("BATALLA", "T-Rex", "105 ATK", "Dragon", "120 ATK", "Dragon", "Victoria epica").unwrap();
        assert_eq!(&vs[0..8], b"\x89PNG\r\n\x1a\n");
        let lista = cards::render_lista_card_png("INVENTARIO", "Tus objetos", "#38bdf8", "Pico\tx5\t100\tok\nEscudo\tLocked\t0\tlock").unwrap();
        assert_eq!(&lista[0..8], b"\x89PNG\r\n\x1a\n");

        for (k, est) in [
            ("ttt", "XO..X...O"),
            ("c4", "....................................RA...."),
            ("naval", "H.M......................"),
            ("ahorcado", "3|N A _ U T _"),
        ] {
            let tab = cards::render_tablero_card_png(k, "JUEGO", "Turno", est).unwrap();
            assert_eq!(&tab[0..8], b"\x89PNG\r\n\x1a\n");
        }

        // Spam trigram detector
        assert!(!state::spam_check("g:u1", "hola compra monedas gratis ahora", 1000).0);
        assert!(!state::spam_check("g:u1", "hola compra monedas gratis ya!", 2000).0);
        let r3 = state::spam_check("g:u1", "hola compra monedas gratis ahora!", 3000);
        assert!(r3.0 && r3.1 >= 70);
    }
}
