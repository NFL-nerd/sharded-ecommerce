@echo off
title Stop Dual MariaDB Nodes
echo Mematikan Node 2 (Port 3307)...
D:\xampp\mysql\bin\mysqladmin.exe -h 127.0.0.1 -P 3307 -u root shutdown
echo Mematikan Node 1 (Port 3306)...
D:\xampp\mysql\bin\mysqladmin.exe -h 127.0.0.1 -P 3306 -u root shutdown
echo Kedua node dimatikan dengan bersih.
pause
