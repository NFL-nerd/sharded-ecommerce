@echo off
title Web Server Sistem Akademik Terdistribusi
echo Menjalankan PHP Built-in Web Server di http://127.0.0.1:8000 ...
start "" http://127.0.0.1:8000
D:\xampp\php\php.exe -S 127.0.0.1:8000 -t D:\Tugas\db-terdistribusi\web
