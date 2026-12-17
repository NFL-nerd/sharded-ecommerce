@echo off
title Start Dual MariaDB Nodes (3306 & 3307)
echo Menjalankan Node 1 (Master - Port 3306)...
start "MariaDB Node 1 (Master :3306)" D:\xampp\mysql\bin\mysqld.exe --defaults-file=D:\Tugas\db-terdistribusi\config\my-node1.ini --console
timeout /t 2 /nobreak >nul
echo Menjalankan Node 2 (Replica - Port 3307)...
start "MariaDB Node 2 (Replica :3307)" D:\xampp\mysql\bin\mysqld.exe --defaults-file=D:\Tugas\db-terdistribusi\config\my-node2.ini --console
echo Kedua node berhasil dijalankan!
pause
