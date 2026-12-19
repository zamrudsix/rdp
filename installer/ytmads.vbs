' YTmads Studio — jalankan server (tersembunyi) lalu buka jendela aplikasi.
Option Explicit
Dim sh, fso, dir, i
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir

Function ServerHidup()
  Dim x
  On Error Resume Next
  Set x = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  x.setTimeouts 1000, 1000, 1000, 1000
  x.open "GET", "http://127.0.0.1:7620/", False
  x.send
  ServerHidup = (Err.Number = 0)
  Err.Clear
  On Error GoTo 0
End Function

If Not ServerHidup() Then
  sh.Environment("PROCESS")("PATH") = dir & "\runtime\ffmpeg;" & sh.Environment("PROCESS")("PATH")
  sh.Environment("PROCESS")("YTMADS_HOST") = "127.0.0.1"
  sh.Environment("PROCESS")("YTMADS_PORT") = "7620"
  sh.Run """" & dir & "\runtime\node.exe"" server.js", 0, False
  For i = 1 To 30
    WScript.Sleep 1000
    If ServerHidup() Then Exit For
  Next
End If

sh.Run "cmd /c start """" msedge --app=http://localhost:7620", 0, False
