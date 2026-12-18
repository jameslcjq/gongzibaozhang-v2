该目录用于随主安装包内置离线 OCR 运行时（resources/archive-ocr/）。
打包发布前在 E:\工资报账-档案开发\app 目录执行：
  npm.cmd run prepare:archive-ocr
脚本会通过 PyInstaller 构建 archive-ocr-worker.exe 及离线模型目录，并自动运行合成表格冒烟校验。
二进制运行时产物由 .gitignore 忽略，不提交进 Git 仓库。
