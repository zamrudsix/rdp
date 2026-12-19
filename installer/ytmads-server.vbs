' Hanya menjalankan server di latar (dipakai untuk mulai otomatis saat login Windows).
Option Explicit
Dim sh, fso, dir
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
sh.Environment("PROCESS")("PATH") = dir & "\runtime\ffmpeg;" & sh.Environment("PROCESS")("PATH")
sh.Environment("PROCESS")("YTMADS_HOST") = "127.0.0.1"
sh.Environment("PROCESS")("YTMADS_PORT") = "7620"
sh.Run """" & dir & "\runtime\node.exe"" server.js", 0, False
