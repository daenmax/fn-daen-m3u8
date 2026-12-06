#!/bin/bash
#
# N_m3u8DL-RE 启动包装。
#
# 为什么需要它：
#   - 分片数量很大时（1000+ 片），默认的 ffmpeg concat 协议会一次性打开所有分片，
#     容易触发 "Too many open files"；这里尽量把文件句柄上限提到硬上限。
#   - 使用 exec，保证 Node 记录到的 PID 就是下载器本身，便于停止/杀进程组。
#
# 用法：run_n18.sh <N_m3u8DL-RE 路径> <下载器参数...>

set -u

bin="$1"
shift

if [ -z "$bin" ] || [ ! -f "$bin" ]; then
    echo "N_m3u8DL-RE 不存在：$bin" >&2
    exit 127
fi

hard="$(ulimit -Hn 2>/dev/null || true)"
case "$hard" in
    unlimited)
        ulimit -n unlimited 2>/dev/null || true
        ;;
    ''|*[!0-9]*)
        ;;
    *)
        if [ "$hard" -gt 1024 ]; then
            ulimit -n "$hard" 2>/dev/null || true
        fi
        ;;
esac

exec "$bin" "$@"
