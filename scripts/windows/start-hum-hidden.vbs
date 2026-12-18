Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
runnerScript = scriptDir & "\run-hum-server.mjs"
shell.Run "node.exe """ & runnerScript & """", 0, False
