fn main() {
    let path = std::env::args().nth(1).expect("需要 emf 路径");
    let out = std::env::args().nth(2).expect("需要输出 png 路径");
    let bytes = std::fs::read(&path).expect("读不到 emf");
    match soroban_lib::metafile::rasterize(&bytes, 2.0) {
        Ok(base64) => {
            let data = base64_decode(&base64);
            std::fs::write(&out, &data).expect("写不了 png");
            println!("ok {} bytes", data.len());
        }
        Err(error) => println!("err {error}"),
    }
}

fn base64_decode(input: &str) -> Vec<u8> {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut lookup = [255u8; 256];
    for (index, byte) in TABLE.iter().enumerate() {
        lookup[*byte as usize] = index as u8;
    }
    let mut out = Vec::new();
    let mut buffer = 0u32;
    let mut bits = 0;
    for byte in input.bytes() {
        let value = lookup[byte as usize];
        if value == 255 {
            continue;
        }
        buffer = (buffer << 6) | value as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
        }
    }
    out
}