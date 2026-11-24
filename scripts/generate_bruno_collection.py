#!/usr/bin/env python3
"""
Convert the Rook API Postman Collection into a native Bruno collection structure
with environments, auto-auth scripts, path variables, query parameters, and documentation.
"""

import json
import re
import shutil
from pathlib import Path

repo_root = Path(__file__).resolve().parent.parent
col_path = repo_root / "rook_postman_collection.json"
bruno_dir = repo_root / "bruno"

def sanitize_filename(name: str) -> str:
    s = re.sub(r'[\\/*?:"<>|]', '-', name)
    s = re.sub(r'\s+', ' ', s).strip()
    return s[:80]

def main():
    if bruno_dir.exists():
        shutil.rmtree(bruno_dir)
    bruno_dir.mkdir(parents=True, exist_ok=True)
    
    # 1. Create bruno.json
    bruno_config = {
        "version": "1",
        "name": "Rook API",
        "type": "http-collection",
        "ignore": [
            "node_modules",
            ".git"
        ]
    }
    with open(bruno_dir / "bruno.json", "w", encoding="utf-8") as f:
        json.dump(bruno_config, f, indent=2)
        
    # 2. Create collection.bru
    collection_bru = (
        "auth {\n"
        "  mode: bearer\n"
        "}\n\n"
        "auth:bearer {\n"
        "  token: {{token}}\n"
        "}\n"
    )
    with open(bruno_dir / "collection.bru", "w", encoding="utf-8") as f:
        f.write(collection_bru)
        
    # 3. Create environments
    envs_dir = bruno_dir / "environments"
    envs_dir.mkdir(exist_ok=True)
    
    local_env = (
        "vars {\n"
        "  baseUrl: http://localhost:8081\n"
        "  orgId: 1\n"
        "  token: \n"
        "}\n"
    )
    with open(envs_dir / "Local.bru", "w", encoding="utf-8") as f:
        f.write(local_env)

    prod_env = (
        "vars {\n"
        "  baseUrl: https://api.yourdomain.com\n"
        "  orgId: 1\n"
        "  token: \n"
        "}\n"
    )
    with open(envs_dir / "Production.bru", "w", encoding="utf-8") as f:
        f.write(prod_env)
        
    # 4. Load Postman Collection
    with open(col_path, "r", encoding="utf-8") as f:
        col = json.load(f)
        
    total_requests = 0
    
    for folder in col.get("item", []):
        folder_name = folder.get("name", "Other")
        target_folder = bruno_dir / folder_name
        target_folder.mkdir(parents=True, exist_ok=True)
        
        # Create folder.bru for documentation if present
        f_desc = folder.get("description", "")
        if f_desc:
            with open(target_folder / "folder.bru", "w", encoding="utf-8") as ff:
                ff.write(f"meta {{\n  name: {folder_name}\n}}\n\ndocs {{\n  {f_desc}\n}}\n")
                
        seq = 1
        for req_item in folder.get("item", []):
            name = req_item.get("name", "Request")
            request = req_item.get("request", {})
            method = request.get("method", "GET").lower()
            url_data = request.get("url", {})
            
            raw_url = url_data.get("raw", "")
            # strip query string from url if any
            clean_url = raw_url.split("?")[0]
            
            # Auth mode
            is_auth_free = (
                "/auth/login" in clean_url or 
                "/auth/refresh" in clean_url or 
                "/health" in clean_url or 
                "/ready" in clean_url or
                "/firebase/exchange" in clean_url
            )
            auth_mode = "none" if is_auth_free else "inherit"
            
            # Body
            body_info = request.get("body", {})
            body_mode = body_info.get("mode", "none")
            if body_mode == "raw":
                bru_body_type = "json"
                raw_json = body_info.get("raw", "")
            elif body_mode == "formdata":
                bru_body_type = "multipartForm"
                raw_json = ""
            else:
                bru_body_type = "none"
                raw_json = ""
                
            # Build .bru content
            lines = []
            lines.append("meta {")
            lines.append(f"  name: {name}")
            lines.append("  type: http")
            lines.append(f"  seq: {seq}")
            lines.append("}")
            lines.append("")
            
            lines.append(f"{method} {{")
            lines.append(f"  url: {clean_url}")
            lines.append(f"  body: {bru_body_type}")
            lines.append(f"  auth: {auth_mode}")
            lines.append("}")
            lines.append("")
            
            # Path parameters
            variables = url_data.get("variable", [])
            if variables:
                lines.append("params:path {")
                for v in variables:
                    vkey = v.get("key", "")
                    vval = v.get("value", "1")
                    lines.append(f"  {vkey}: {vval}")
                lines.append("}")
                lines.append("")
                
            # Query parameters
            queries = url_data.get("query", [])
            if queries:
                lines.append("params:query {")
                for q in queries:
                    qkey = q.get("key", "")
                    qval = q.get("value", "")
                    disabled = q.get("disabled", False)
                    prefix = "~" if disabled else ""
                    lines.append(f"  {prefix}{qkey}: {qval}")
                lines.append("}")
                lines.append("")
                
            # Headers
            headers = request.get("header", [])
            if headers:
                lines.append("headers {")
                for h in headers:
                    hkey = h.get("key", "")
                    hval = h.get("value", "")
                    lines.append(f"  {hkey}: {hval}")
                lines.append("}")
                lines.append("")
                
            # Body JSON
            if bru_body_type == "json" and raw_json:
                lines.append("body:json {")
                lines.append(raw_json)
                lines.append("}")
                lines.append("")
                
            # Body multipart
            if bru_body_type == "multipartForm":
                lines.append("body:multipart-form {")
                lines.append("  file: @file()")
                lines.append("}")
                lines.append("")
                
            # Post-response script for login
            if "/auth/login" in clean_url and method == "post":
                lines.append("script:post-response {")
                lines.append("  if (res.getStatus() === 200) {")
                lines.append("    const data = res.getBody();")
                lines.append("    if (data && data.access_token) {")
                lines.append('      bru.setEnvVar("token", data.access_token);')
                lines.append('      console.log("Updated Bruno environment variable \'token\'");')
                lines.append("    }")
                lines.append("  }")
                lines.append("}")
                lines.append("")
                
            # Documentation
            desc = request.get("description", "")
            if desc:
                lines.append("docs {")
                lines.append(desc)
                lines.append("}")
                lines.append("")
                
            file_name = f"{seq:02d} - {sanitize_filename(name)}.bru"
            file_path = target_folder / file_name
            with open(file_path, "w", encoding="utf-8") as bf:
                bf.write("\n".join(lines).strip() + "\n")
                
            seq += 1
            total_requests += 1

    print(f"✓ Generated native Bruno collection with {total_requests} requests across {len(col.get('item', []))} folders!")
    print(f"✓ Directory: {bruno_dir}")

if __name__ == "__main__":
    main()
