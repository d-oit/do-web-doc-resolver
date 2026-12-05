//! HTML-to-text stripping for the direct-fetch provider.
//!
//! Split from `direct_fetch.rs` to keep each source file under the 500-line limit.

/// Decode basic HTML entities using a byte-slice lookahead scanner for optimal performance
fn decode_entities(text: &str) -> String {
    if !text.contains('&') && !text.contains('\u{2060}') {
        return text.to_string();
    }

    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut result = String::with_capacity(len);
    let mut i = 0;

    while i < len {
        let b = bytes[i];

        if b == b'&' {
            let rest = &bytes[i + 1..];
            let limit = rest.len().min(10);
            if let Some(semi_pos) = rest[..limit].iter().position(|&c| c == b';') {
                let entity = &text[i + 1..i + 1 + semi_pos];
                let decoded = match entity {
                    "lt" => Some("<"),
                    "gt" => Some(">"),
                    "quot" => Some("\""),
                    "#x27" | "#39" => Some("'"),
                    "nbsp" => Some(" "),
                    "copy" => Some("©"),
                    "reg" => Some("®"),
                    "trade" => Some("™"),
                    "ndash" => Some("–"),
                    "mdash" => Some("—"),
                    "lsquo" => Some("‘"),
                    "rsquo" => Some("’"),
                    "ldquo" => Some("“"),
                    "rdquo" => Some("”"),
                    "#91" => Some("["),
                    "#93" => Some("]"),
                    "#8288" => Some(""),
                    "amp" => Some("&"),
                    _ => None,
                };

                if let Some(d) = decoded {
                    result.push_str(d);
                    i += 1 + semi_pos + 1;
                    continue;
                }
            }
        }

        // Byte check for \u{2060} word joiner (UTF-8 sequence: 0xE2 0x81 0xA0)
        if b == 0xE2 && i + 2 < len && bytes[i + 1] == 0x81 && bytes[i + 2] == 0xA0 {
            i += 3;
            continue;
        }

        if b.is_ascii() {
            result.push(b as char);
            i += 1;
        } else {
            let ch = text[i..].chars().next().unwrap();
            result.push(ch);
            i += ch.len_utf8();
        }
    }

    result
}

/// Get an attribute value from a tag string
fn get_attribute(tag_content: &str, attr_name: &str) -> Option<String> {
    let lower = tag_content.to_lowercase();
    let pattern = format!("{}=", attr_name);
    if let Some(start) = lower.find(&pattern) {
        let value_part = &tag_content[start + pattern.len()..];
        if let Some(stripped) = value_part.strip_prefix('"') {
            if let Some(end) = stripped.find('"') {
                return Some(stripped[..end].to_string());
            }
        } else if let Some(stripped) = value_part.strip_prefix('\'') {
            if let Some(end) = stripped.find('\'') {
                return Some(stripped[..end].to_string());
            }
        } else {
            // Unquoted attribute
            let end = value_part
                .find(|c: char| c.is_whitespace() || c == '/' || c == '>')
                .unwrap_or(value_part.len());
            return Some(value_part[..end].to_string());
        }
    }
    None
}

/// Check if an HTML tag name represents a block-level element
fn is_block_tag(tag: &str) -> bool {
    matches!(
        tag,
        "p" | "div"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "li"
            | "tr"
            | "pre"
            | "br"
            | "article"
            | "section"
            | "header"
            | "footer"
            | "nav"
            | "aside"
            | "main"
            | "figure"
            | "figcaption"
    )
}

/// Parse language hint from class attribute
fn parse_language_hint(class_attr: &str) -> Option<String> {
    for part in class_attr.split_whitespace() {
        if let Some(lang) = part.strip_prefix("language-") {
            return Some(lang.to_string());
        }
        if let Some(lang) = part.strip_prefix("lang-") {
            return Some(lang.to_string());
        }
        if part == "rust" {
            return Some("rust".to_string());
        }
    }
    None
}

/// State for HTML stripping
struct StripperState {
    result: String,
    skip_content_depth: usize,
    in_pre: bool,
    current_pre_lang: String,
    last_formula: String, // Track last extracted formula for deduplication
}

impl StripperState {
    fn new() -> Self {
        Self {
            result: String::new(),
            skip_content_depth: 0,
            in_pre: false,
            current_pre_lang: String::new(),
            last_formula: String::new(),
        }
    }

    fn handle_tag(&mut self, tag_content: &str) {
        let tag_lower = tag_content.to_lowercase();
        let is_closing = tag_lower.starts_with('/');
        let tag_name = tag_lower
            .trim_start_matches('/')
            .split_whitespace()
            .next()
            .unwrap_or("");

        if matches!(tag_name, "script" | "style" | "svg" | "noscript") {
            if is_closing {
                self.skip_content_depth = self.skip_content_depth.saturating_sub(1);
            } else if !tag_lower.trim().ends_with('/') {
                self.skip_content_depth += 1;
            }
            return;
        }

        if tag_name == "math" {
            if is_closing {
                self.skip_content_depth = self.skip_content_depth.saturating_sub(1);
            } else if !tag_lower.trim().ends_with('/') {
                self.skip_content_depth += 1;
                // Legacy markup carries the TeX source in `alttext`; current
                // MediaWiki emits `<math data-mw='{"body":{"extsrc":"..."}}'>`
                // with MathML children instead. Prefer alttext, fall back to
                // the extsrc LaTeX source so formulas keep extracting as $..$.
                let formula = get_attribute(tag_content, "alttext").or_else(|| {
                    get_attribute(tag_content, "data-mw").and_then(|dm| extract_extsrc(&dm))
                });
                if let Some(formula) = formula {
                    let formula = formula.trim().to_string();
                    let normalized = normalize_formula(&formula);
                    if !formula.is_empty() && normalized != self.last_formula {
                        self.result.push_str(" $");
                        self.result.push_str(&formula);
                        self.result.push_str("$ ");
                        self.last_formula = normalized;
                    }
                }
            }
            return;
        }

        if self.skip_content_depth > 0 {
            return;
        }

        if is_closing {
            self.handle_closing_tag(tag_name);
        } else {
            self.handle_opening_tag(tag_name, tag_content);
        }
    }

    fn handle_opening_tag(&mut self, tag_name: &str, tag_content: &str) {
        if is_block_tag(tag_name) && !self.result.is_empty() && !self.result.ends_with('\n') {
            self.result.push('\n');
        }

        match tag_name {
            "code" => {
                if !self.in_pre {
                    self.result.push('`');
                } else if self.current_pre_lang.is_empty() {
                    if let Some(lang) =
                        get_attribute(tag_content, "class").and_then(|c| parse_language_hint(&c))
                    {
                        if self.result.ends_with("\n```\n") {
                            self.result.truncate(self.result.len() - 1);
                            self.result.push_str(&lang);
                            self.result.push('\n');
                            self.current_pre_lang = lang;
                        }
                    }
                }
            }
            "pre" => {
                self.in_pre = true;
                self.current_pre_lang = get_attribute(tag_content, "class")
                    .and_then(|c| parse_language_hint(&c))
                    .unwrap_or_default();
                self.result.push_str("\n```");
                self.result.push_str(&self.current_pre_lang);
                self.result.push('\n');
            }
            "img" => {
                if let Some(alt) = get_attribute(tag_content, "alt") {
                    if !alt.is_empty() {
                        let trimmed_alt = alt.trim();
                        if trimmed_alt.contains('\\')
                            || trimmed_alt.contains('^')
                            || trimmed_alt.contains('_')
                        {
                            let normalized = normalize_formula(trimmed_alt);
                            if normalized != self.last_formula {
                                self.result.push(' ');
                                let has_delimiters = trimmed_alt.starts_with('$')
                                    || trimmed_alt.starts_with("\\(")
                                    || trimmed_alt.starts_with("\\[");

                                if !has_delimiters {
                                    self.result.push('$');
                                }
                                self.result.push_str(trimmed_alt);
                                if !has_delimiters {
                                    self.result.push('$');
                                }
                                self.result.push(' ');
                                self.last_formula = normalized;
                            }
                        } else {
                            self.result.push(' ');
                            self.result.push_str(&alt);
                            self.result.push(' ');
                        }
                    }
                }
            }
            _ => {}
        }
    }

    fn handle_closing_tag(&mut self, tag_name: &str) {
        match tag_name {
            "code" => {
                if !self.in_pre {
                    self.result.push('`');
                }
            }
            "pre" => {
                self.in_pre = false;
                if !self.result.ends_with('\n') {
                    self.result.push('\n');
                }
                self.result.push_str("```\n");
            }
            _ => {
                if is_block_tag(tag_name) && !self.result.is_empty() && !self.result.ends_with('\n')
                {
                    self.result.push('\n');
                }
            }
        }
    }
}

/// Extract the `extsrc` TeX source from a MediaWiki `data-mw` attribute value.
///
/// The value is JSON like `{"body":{"extsrc":"\\textstyle x^2"}}`; parse
/// just that key with minimal unescaping (`\\` -> `\`, `\"` -> `"`)
/// instead of pulling in a JSON dependency for one attribute.
fn extract_extsrc(data_mw: &str) -> Option<String> {
    let key = data_mw.find("\"extsrc\"")?;
    let after_key = &data_mw[key + "\"extsrc\"".len()..];
    let colon = after_key.find(':')?;
    let mut chars = after_key[colon + 1..].trim_start().chars();
    if chars.next()? != '"' {
        return None;
    }
    let rest = chars.as_str();
    let mut out = String::with_capacity(rest.len());
    let mut escaped = false;
    for ch in rest.chars() {
        if escaped {
            match ch {
                '\\' => out.push('\\'),
                '"' => out.push('"'),
                '/' => out.push('/'),
                'n' => out.push('\n'),
                't' => out.push('\t'),
                'r' => out.push('\r'),
                _ => {
                    out.push('\\');
                    out.push(ch);
                }
            }
            escaped = false;
        } else if ch == '\\' {
            escaped = true;
        } else if ch == '"' {
            return Some(out);
        } else {
            out.push(ch);
        }
    }
    None
}

/// Normalize a LaTeX formula for deduplication
fn normalize_formula(formula: &str) -> String {
    formula
        .replace("{\\displaystyle", "")
        .replace(['}', '\\', ' '], "")
        .trim()
        .to_lowercase()
}

/// Strip HTML tags and convert to plain text with basic formatting
pub(crate) fn strip_html(html: &str) -> String {
    let mut state = StripperState::new();
    let mut in_tag = false;
    let mut current_tag = String::new();
    let mut quote_char: Option<char> = None;

    let mut chars = html.chars().peekable();
    while let Some(ch) = chars.next() {
        if in_tag {
            if let Some(q) = quote_char {
                if ch == q {
                    quote_char = None;
                }
                current_tag.push(ch);
            } else if ch == '"' || ch == '\'' {
                quote_char = Some(ch);
                current_tag.push(ch);
            } else if ch == '>' {
                in_tag = false;
                state.handle_tag(&current_tag);

                // If we just entered a script or style tag, look for the closing tag
                // to avoid getting tripped up by '<' or '>' inside the content
                let tag_lower = current_tag.to_lowercase();
                let tag_name = tag_lower.split_whitespace().next().unwrap_or("");
                if matches!(tag_name, "script" | "style") && !tag_lower.starts_with('/') {
                    // Optimized skip: look for </script or </style efficiently
                    let close_tag_start = format!("</{}", tag_name);
                    let mut buffer = String::with_capacity(tag_name.len() + 2);
                    for c in chars.by_ref() {
                        if c == '<' {
                            buffer.clear();
                            buffer.push('<');
                        } else if !buffer.is_empty() {
                            buffer.push(c);
                            if buffer.to_lowercase() == close_tag_start {
                                // Found it, now eat until >
                                for next_c in chars.by_ref() {
                                    if next_c == '>' {
                                        break;
                                    }
                                }
                                break;
                            }
                            if buffer.len() > close_tag_start.len() {
                                buffer.clear();
                            }
                        }
                    }
                    // We've skipped the content and the closing tag
                    state.skip_content_depth = state.skip_content_depth.saturating_sub(1);
                }
            } else {
                current_tag.push(ch);
            }
        } else if ch == '<' {
            // Special handling for comments
            let next_3: String = chars.clone().take(3).collect();
            if next_3 == "!--" {
                current_tag.clear();
                // Skip comment
                for c in chars.by_ref() {
                    if c == '>' && current_tag.ends_with("--") {
                        break;
                    }
                    current_tag.push(c);
                }
                continue;
            }
            in_tag = true;
            current_tag.clear();
            quote_char = None;
        } else if state.skip_content_depth == 0 {
            state.result.push(ch);
        }
    }

    let decoded = decode_entities(&state.result);

    // Clean up whitespace
    let mut final_result = String::new();
    let mut last_was_empty = false;
    let mut in_code_block = false;

    for line in decoded.lines() {
        let is_code_fence = line.trim_start().starts_with("```");
        let trimmed = if is_code_fence {
            in_code_block = !in_code_block;
            line.trim()
        } else if in_code_block {
            line.trim_end()
        } else {
            line.trim()
        };

        if trimmed.is_empty() {
            if in_code_block {
                final_result.push('\n');
                last_was_empty = false;
            } else if !last_was_empty && !final_result.is_empty() {
                final_result.push_str("\n\n");
                last_was_empty = true;
            }
        } else {
            final_result.push_str(trimmed);
            final_result.push('\n');
            last_was_empty = false;
        }
    }

    final_result.trim().to_string()
}
