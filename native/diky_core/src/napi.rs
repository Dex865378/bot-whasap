#![allow(non_camel_case_types, dead_code)]

use std::ffi::{c_void, CStr};
use std::ptr;
use std::sync::OnceLock;

pub type napi_env = *mut c_void;
pub type napi_value = *mut c_void;
pub type napi_callback_info = *mut c_void;
pub type napi_deferred = *mut c_void;
pub type napi_async_work = *mut c_void;
pub type napi_status = i32;

pub const NAPI_OK: napi_status = 0;
pub const NAPI_AUTO_LENGTH: usize = usize::MAX;

pub const NAPI_UNDEFINED: i32 = 0;
pub const NAPI_NULL: i32 = 1;
pub const NAPI_BOOLEAN: i32 = 2;
pub const NAPI_NUMBER: i32 = 3;
pub const NAPI_STRING: i32 = 4;

pub type napi_callback = unsafe extern "C" fn(napi_env, napi_callback_info) -> napi_value;
pub type napi_async_execute_callback = unsafe extern "C" fn(napi_env, *mut c_void);
pub type napi_async_complete_callback = unsafe extern "C" fn(napi_env, napi_status, *mut c_void);

pub struct NapiApi {
    pub get_cb_info: unsafe extern "C" fn(
        napi_env,
        napi_callback_info,
        *mut usize,
        *mut napi_value,
        *mut napi_value,
        *mut *mut c_void,
    ) -> napi_status,
    pub get_buffer_info:
        unsafe extern "C" fn(napi_env, napi_value, *mut *mut c_void, *mut usize) -> napi_status,
    pub create_buffer_copy: unsafe extern "C" fn(
        napi_env,
        usize,
        *const c_void,
        *mut *mut c_void,
        *mut napi_value,
    ) -> napi_status,
    pub is_buffer: unsafe extern "C" fn(napi_env, napi_value, *mut bool) -> napi_status,
    pub typeof_: unsafe extern "C" fn(napi_env, napi_value, *mut i32) -> napi_status,
    pub get_value_string_utf8:
        unsafe extern "C" fn(napi_env, napi_value, *mut u8, usize, *mut usize) -> napi_status,
    pub create_string_utf8:
        unsafe extern "C" fn(napi_env, *const u8, usize, *mut napi_value) -> napi_status,
    pub get_value_double: unsafe extern "C" fn(napi_env, napi_value, *mut f64) -> napi_status,
    pub get_value_int64: unsafe extern "C" fn(napi_env, napi_value, *mut i64) -> napi_status,
    pub get_value_uint32: unsafe extern "C" fn(napi_env, napi_value, *mut u32) -> napi_status,
    pub get_value_bool: unsafe extern "C" fn(napi_env, napi_value, *mut bool) -> napi_status,
    pub create_double: unsafe extern "C" fn(napi_env, f64, *mut napi_value) -> napi_status,
    pub create_int64: unsafe extern "C" fn(napi_env, i64, *mut napi_value) -> napi_status,
    pub create_uint32: unsafe extern "C" fn(napi_env, u32, *mut napi_value) -> napi_status,
    pub get_boolean: unsafe extern "C" fn(napi_env, bool, *mut napi_value) -> napi_status,
    pub get_null: unsafe extern "C" fn(napi_env, *mut napi_value) -> napi_status,
    pub get_undefined: unsafe extern "C" fn(napi_env, *mut napi_value) -> napi_status,
    pub create_object: unsafe extern "C" fn(napi_env, *mut napi_value) -> napi_status,
    pub create_array_with_length:
        unsafe extern "C" fn(napi_env, usize, *mut napi_value) -> napi_status,
    pub get_array_length: unsafe extern "C" fn(napi_env, napi_value, *mut u32) -> napi_status,
    pub get_element:
        unsafe extern "C" fn(napi_env, napi_value, u32, *mut napi_value) -> napi_status,
    pub set_element: unsafe extern "C" fn(napi_env, napi_value, u32, napi_value) -> napi_status,
    pub set_named_property:
        unsafe extern "C" fn(napi_env, napi_value, *const i8, napi_value) -> napi_status,
    pub create_function: unsafe extern "C" fn(
        napi_env,
        *const i8,
        usize,
        napi_callback,
        *mut c_void,
        *mut napi_value,
    ) -> napi_status,
    pub create_error:
        unsafe extern "C" fn(napi_env, napi_value, napi_value, *mut napi_value) -> napi_status,
    pub throw_error: unsafe extern "C" fn(napi_env, *const i8, *const i8) -> napi_status,
    pub create_promise:
        unsafe extern "C" fn(napi_env, *mut napi_deferred, *mut napi_value) -> napi_status,
    pub resolve_deferred: unsafe extern "C" fn(napi_env, napi_deferred, napi_value) -> napi_status,
    pub reject_deferred: unsafe extern "C" fn(napi_env, napi_deferred, napi_value) -> napi_status,
    pub create_async_work: unsafe extern "C" fn(
        napi_env,
        napi_value,
        napi_value,
        napi_async_execute_callback,
        napi_async_complete_callback,
        *mut c_void,
        *mut napi_async_work,
    ) -> napi_status,
    pub queue_async_work: unsafe extern "C" fn(napi_env, napi_async_work) -> napi_status,
    pub delete_async_work: unsafe extern "C" fn(napi_env, napi_async_work) -> napi_status,
}

#[cfg(windows)]
extern "system" {
    fn GetModuleHandleA(lpModuleName: *const i8) -> *mut c_void;
    fn GetProcAddress(hModule: *mut c_void, lpProcName: *const i8) -> *mut c_void;
}

#[cfg(unix)]
extern "C" {
    fn dlsym(handle: *mut c_void, symbol: *const i8) -> *mut c_void;
}

unsafe fn load_symbol(name: &[u8]) -> *mut c_void {
    #[cfg(windows)]
    {
        let h = GetModuleHandleA(ptr::null());
        let p = GetProcAddress(h, name.as_ptr() as *const i8);
        if !p.is_null() {
            return p;
        }
        let h2 = GetModuleHandleA(b"node.dll\0".as_ptr() as *const i8);
        if !h2.is_null() {
            return GetProcAddress(h2, name.as_ptr() as *const i8);
        }
        ptr::null_mut()
    }
    #[cfg(unix)]
    {
        dlsym(ptr::null_mut(), name.as_ptr() as *const i8)
    }
}

static NAPI: OnceLock<NapiApi> = OnceLock::new();

pub unsafe fn api() -> &'static NapiApi {
    NAPI.get_or_init(|| {
        macro_rules! sym {
            ($name:literal) => {
                std::mem::transmute(load_symbol(concat!($name, "\0").as_bytes()))
            };
        }
        NapiApi {
            get_cb_info: sym!("napi_get_cb_info"),
            get_buffer_info: sym!("napi_get_buffer_info"),
            create_buffer_copy: sym!("napi_create_buffer_copy"),
            is_buffer: sym!("napi_is_buffer"),
            typeof_: sym!("napi_typeof"),
            get_value_string_utf8: sym!("napi_get_value_string_utf8"),
            create_string_utf8: sym!("napi_create_string_utf8"),
            get_value_double: sym!("napi_get_value_double"),
            get_value_int64: sym!("napi_get_value_int64"),
            get_value_uint32: sym!("napi_get_value_uint32"),
            get_value_bool: sym!("napi_get_value_bool"),
            create_double: sym!("napi_create_double"),
            create_int64: sym!("napi_create_int64"),
            create_uint32: sym!("napi_create_uint32"),
            get_boolean: sym!("napi_get_boolean"),
            get_null: sym!("napi_get_null"),
            get_undefined: sym!("napi_get_undefined"),
            create_object: sym!("napi_create_object"),
            create_array_with_length: sym!("napi_create_array_with_length"),
            get_array_length: sym!("napi_get_array_length"),
            get_element: sym!("napi_get_element"),
            set_element: sym!("napi_set_element"),
            set_named_property: sym!("napi_set_named_property"),
            create_function: sym!("napi_create_function"),
            create_error: sym!("napi_create_error"),
            throw_error: sym!("napi_throw_error"),
            create_promise: sym!("napi_create_promise"),
            resolve_deferred: sym!("napi_resolve_deferred"),
            reject_deferred: sym!("napi_reject_deferred"),
            create_async_work: sym!("napi_create_async_work"),
            queue_async_work: sym!("napi_queue_async_work"),
            delete_async_work: sym!("napi_delete_async_work"),
        }
    })
}

pub unsafe fn get_args<const N: usize>(
    env: napi_env,
    info: napi_callback_info,
) -> Option<(usize, [napi_value; N])> {
    let mut argc = N;
    let mut argv = [ptr::null_mut(); N];
    let st = (api().get_cb_info)(
        env,
        info,
        &mut argc,
        argv.as_mut_ptr(),
        ptr::null_mut(),
        ptr::null_mut(),
    );
    if st != NAPI_OK {
        return None;
    }
    Some((argc, argv))
}

pub unsafe fn js_null(env: napi_env) -> napi_value {
    let mut v = ptr::null_mut();
    (api().get_null)(env, &mut v);
    v
}

pub unsafe fn js_undefined(env: napi_env) -> napi_value {
    let mut v = ptr::null_mut();
    (api().get_undefined)(env, &mut v);
    v
}

pub unsafe fn js_bool(env: napi_env, b: bool) -> napi_value {
    let mut v = ptr::null_mut();
    (api().get_boolean)(env, b, &mut v);
    v
}

pub unsafe fn js_u32(env: napi_env, n: u32) -> napi_value {
    let mut v = ptr::null_mut();
    (api().create_uint32)(env, n, &mut v);
    v
}

pub unsafe fn js_i64(env: napi_env, n: i64) -> napi_value {
    let mut v = ptr::null_mut();
    (api().create_int64)(env, n, &mut v);
    v
}

pub unsafe fn js_f64(env: napi_env, n: f64) -> napi_value {
    let mut v = ptr::null_mut();
    (api().create_double)(env, n, &mut v);
    v
}

pub unsafe fn js_str(env: napi_env, s: &str) -> napi_value {
    let mut v = ptr::null_mut();
    (api().create_string_utf8)(env, s.as_ptr(), s.len(), &mut v);
    v
}

pub unsafe fn js_buffer(env: napi_env, data: &[u8]) -> napi_value {
    let mut v = ptr::null_mut();
    let ptr_in = if data.is_empty() {
        ptr::NonNull::<u8>::dangling().as_ptr()
    } else {
        data.as_ptr()
    };
    (api().create_buffer_copy)(env, data.len(), ptr_in as *const c_void, ptr::null_mut(), &mut v);
    v
}

pub unsafe fn read_buffer<'a>(env: napi_env, val: napi_value) -> Option<&'a [u8]> {
    if val.is_null() {
        return None;
    }
    let mut is_buf = false;
    if (api().is_buffer)(env, val, &mut is_buf) != NAPI_OK || !is_buf {
        return None;
    }
    let mut data: *mut c_void = ptr::null_mut();
    let mut len: usize = 0;
    if (api().get_buffer_info)(env, val, &mut data, &mut len) != NAPI_OK {
        return None;
    }
    if len == 0 || data.is_null() {
        return Some(&[]);
    }
    Some(std::slice::from_raw_parts(data as *const u8, len))
}

pub unsafe fn read_string(env: napi_env, val: napi_value) -> Option<String> {
    if val.is_null() {
        return None;
    }
    let mut ty = -1;
    if (api().typeof_)(env, val, &mut ty) != NAPI_OK || ty != NAPI_STRING {
        return None;
    }
    let mut len: usize = 0;
    if (api().get_value_string_utf8)(env, val, ptr::null_mut(), 0, &mut len) != NAPI_OK {
        return None;
    }
    let mut buf = vec![0u8; len + 1];
    let mut written: usize = 0;
    if (api().get_value_string_utf8)(env, val, buf.as_mut_ptr(), buf.len(), &mut written) != NAPI_OK {
        return None;
    }
    buf.truncate(written);
    String::from_utf8(buf).ok()
}

pub unsafe fn read_string_array(env: napi_env, val: napi_value) -> Option<Vec<String>> {
    if val.is_null() {
        return None;
    }
    let mut len: u32 = 0;
    if (api().get_array_length)(env, val, &mut len) != NAPI_OK {
        return None;
    }
    let mut out = Vec::with_capacity(len as usize);
    for i in 0..len {
        let mut elem = ptr::null_mut();
        if (api().get_element)(env, val, i, &mut elem) == NAPI_OK {
            out.push(read_string(env, elem).unwrap_or_default());
        } else {
            out.push(String::new());
        }
    }
    Some(out)
}

pub unsafe fn read_buffer_array(env: napi_env, val: napi_value) -> Option<Vec<Vec<u8>>> {
    if val.is_null() {
        return None;
    }
    let mut len: u32 = 0;
    if (api().get_array_length)(env, val, &mut len) != NAPI_OK {
        return None;
    }
    let mut out = Vec::with_capacity(len as usize);
    for i in 0..len {
        let mut elem = ptr::null_mut();
        if (api().get_element)(env, val, i, &mut elem) == NAPI_OK {
            if let Some(b) = read_buffer(env, elem) {
                out.push(b.to_vec());
            }
        }
    }
    Some(out)
}

pub unsafe fn read_u32(env: napi_env, val: napi_value) -> Option<u32> {
    if val.is_null() {
        return None;
    }
    let mut out = 0u32;
    if (api().get_value_uint32)(env, val, &mut out) == NAPI_OK {
        Some(out)
    } else {
        None
    }
}

pub unsafe fn read_i64(env: napi_env, val: napi_value) -> Option<i64> {
    if val.is_null() {
        return None;
    }
    let mut out = 0i64;
    if (api().get_value_int64)(env, val, &mut out) == NAPI_OK {
        Some(out)
    } else {
        None
    }
}

pub unsafe fn read_f64(env: napi_env, val: napi_value) -> Option<f64> {
    if val.is_null() {
        return None;
    }
    let mut out = 0f64;
    if (api().get_value_double)(env, val, &mut out) == NAPI_OK {
        Some(out)
    } else {
        None
    }
}

pub unsafe fn read_bool(env: napi_env, val: napi_value) -> Option<bool> {
    if val.is_null() {
        return None;
    }
    let mut out = false;
    if (api().get_value_bool)(env, val, &mut out) == NAPI_OK {
        Some(out)
    } else {
        None
    }
}

pub unsafe fn set_prop(env: napi_env, obj: napi_value, name: &CStr, val: napi_value) {
    (api().set_named_property)(env, obj, name.as_ptr(), val);
}

pub unsafe fn export_fn(env: napi_env, exports: napi_value, name: &CStr, cb: napi_callback) {
    let mut fn_val = ptr::null_mut();
    if (api().create_function)(
        env,
        name.as_ptr(),
        NAPI_AUTO_LENGTH,
        cb,
        ptr::null_mut(),
        &mut fn_val,
    ) == NAPI_OK
    {
        (api().set_named_property)(env, exports, name.as_ptr(), fn_val);
    }
}
